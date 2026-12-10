import { PAGE_COST_USD, receiptPrefix, withAwsSession } from '@/app/admin/expense-claims/modules/aws';
import { extractReceipt } from '@/app/admin/expense-claims/modules/receipt';
import { dateIsAmbiguous, findDate, toAmount } from '@/app/admin/expense-claims/modules/values';
import { endFlow, logAudit } from '@/lib/audit';
import { GetExpenseAnalysisCommand } from '@aws-sdk/client-textract';

const SUMMARY = { TOTAL: 'total', AMOUNT_PAID: 'total', INVOICE_RECEIPT_DATE: 'date', TAX: 'gst' };

/** Expense analysis output to a reading: our text rules first, then Textract's own labels where it found them */
const parseExpense = (result, { fileDate = null } = {}) => {
  const documents = result.ExpenseDocuments ?? [];
  const blocks = documents.flatMap((document) => document.Blocks ?? []);
  const lines = blocks.filter((block) => block.BlockType === 'LINE').map((block) => ({ text: block.Text, confidence: block.Confidence, page: block.Page ?? 1, polygon: block.Geometry?.Polygon ?? null }));
  const reading = extractReceipt(lines, { source: 'textract', pages: result.DocumentMetadata?.Pages ?? 1, fileDate });
  const summary = documents.flatMap((document) => document.SummaryFields ?? []);
  const typed = (type) => summary.filter((item) => item.Type?.Text === type && item.ValueDetection?.Text);

  const fields = reading.fields.map((field) => {
    const types = Object.entries(SUMMARY).filter(([, id]) => id === field.id).map(([type]) => type);
    const best = types.flatMap(typed).toSorted((a, b) => b.ValueDetection.Confidence - a.ValueDetection.Confidence)[0];
    if (!best) return field;

    const read = best.ValueDetection.Text;
    const value = field.id === 'date' ? findDate(read) : toAmount(read);
    if (value == null || (field.id === 'gst' && /\bVAT\b/i.test(best.LabelDetection?.Text ?? ''))) return field;

    const confidence = Math.round(Math.min(best.ValueDetection.Confidence, best.Type.Confidence ?? 100));
    const polygon = best.ValueDetection.Geometry?.Polygon ?? field.polygon;
    const route = confidence < 90 ? 'confirm' : field.reason && field.id !== 'gst' ? 'confirm' : 'accept';
    return {
      ...field,
      read,
      value,
      confidence,
      polygon,
      ...(field.id === 'date' && { ambiguous: dateIsAmbiguous(read) }),
      page: best.PageNumber ?? field.page,
      route,
      reason: route === 'confirm' ? (field.reason ?? 'Low confidence in this value') : undefined
    };
  });

  const currency = summary.map((item) => item.Currency?.Code).find(Boolean)?.toUpperCase();
  return {
    ...reading,
    vendor: typed('VENDOR_NAME')[0]?.ValueDetection.Text.slice(0, 120) ?? reading.vendor,
    gstNumber: typed('VENDOR_GST_NUMBER')[0]?.ValueDetection.Text.replaceAll('-', '').toUpperCase() ?? reading.gstNumber,
    taxKind: reading.taxKind ?? (fields.find((field) => field.id === 'gst')?.value ? 'GST' : null),
    fields: fields.map((field) => (field.id === 'currency' && currency && /^[A-Z]{3}$/.test(currency) && field.route === 'confirm' ? { ...field, value: currency, route: 'accept', reason: undefined } : field))
  };
};

/** Locks a receipt's run; every path that changes receipts takes this lock first, as the check does, so none can deadlock */
export const lockRunOf = (sql, receiptId) => sql`SELECT 1 FROM claims.runs WHERE id = (SELECT run_id FROM claims.receipts WHERE id = ${receiptId}) FOR UPDATE`;

/** Ends a read of job `jobId` as `to`, and lets the run leave READING if no other receipt is being read; false if a newer job has the receipt */
export const settleRead = async (sql, id, { to, jobId }) => {
  const [, [row]] = await sql.transaction([
    lockRunOf(sql, id),
    sql`
      WITH settled AS (
        UPDATE claims.receipts SET read_status = ${to}::claims.read_status
        WHERE id = ${id} AND read_status = 'READING' AND textract_job_id IS NOT DISTINCT FROM ${jobId ?? null} RETURNING run_id
      ), released AS (
        UPDATE claims.runs r SET status = CASE WHEN EXISTS (SELECT 1 FROM claims.receipts x WHERE x.run_id = r.id AND x.read_status = 'READING' AND x.id <> ${id})
          THEN 'READING'::claims.run_status ELSE 'NEEDS_REVIEW'::claims.run_status END
        WHERE r.id IN (SELECT run_id FROM settled) AND r.status = 'READING'
      )
      SELECT count(*)::int AS settled FROM settled
    `
  ]);
  return row.settled > 0;
};

/** Saves a finished expense job's reading once, from the webhook or a poll */
export const collectExpense = async (sql, receipt, userId) => {
  const { id } = receipt;
  const resource = { table: 'claims.receipts', id };
  return withAwsSession(sql, { id: userId }, { type: 'claims.read', prefix: receiptPrefix(id), resource, flowId: receipt.read_flow_id }, async ({ flowId, textract }) => {
    const first = await textract.send(new GetExpenseAnalysisCommand({ JobId: receipt.textract_job_id }));
    if (first.JobStatus === 'IN_PROGRESS') return { id, status: 'READING' };

    const read = first.JobStatus === 'SUCCEEDED';
    const documents = [...(first.ExpenseDocuments ?? [])];
    for (let token = first.NextToken; read && token;) {
      const page = await textract.send(new GetExpenseAnalysisCommand({ JobId: receipt.textract_job_id, NextToken: token }));
      documents.push(...(page.ExpenseDocuments ?? []));
      token = page.NextToken;
    }
    const reading = read ? parseExpense({ ExpenseDocuments: documents, DocumentMetadata: first.DocumentMetadata }, { fileDate: receipt.file_date }) : null;
    const cost = read ? reading.pages * PAGE_COST_USD : 0;
    // The reading, the run's paid totals and the audit commit together, and only for the collector that claims the receipt
    await sql
      .transaction([
        lockRunOf(sql, id),
        sql`
          WITH claimed AS (
            UPDATE claims.receipts SET read_status = ${read ? 'READ' : 'FAILED'}, read_route = CASE WHEN ${read} THEN 'textract'::claims.read_route ELSE read_route END,
              reading = COALESCE(${reading && JSON.stringify(reading)}::jsonb, reading), page_count = COALESCE(${reading?.pages ?? null}, page_count), ocr_cost_usd = ocr_cost_usd + ${cost}, read_at = now()
            WHERE id = ${id} AND read_status = 'READING' AND textract_job_id = ${receipt.textract_job_id} RETURNING id
          )
          SELECT (CASE WHEN count(*) = 0 THEN 'already collected' ELSE '0' END)::int FROM claimed
        `,
        sql`
          UPDATE claims.runs r SET paid_pages = paid_pages + ${reading?.pages ?? 0}, ocr_cost_usd = ocr_cost_usd + ${cost},
            status = CASE WHEN r.status = 'CLOSED' THEN r.status
              WHEN EXISTS (SELECT 1 FROM claims.receipts x WHERE x.run_id = r.id AND x.read_status = 'READING') THEN 'READING'::claims.run_status
              ELSE 'NEEDS_REVIEW'::claims.run_status END
          WHERE r.id = (SELECT run_id FROM claims.receipts WHERE id = ${id})
        `,
        logAudit(sql, {
          flowId,
          action: read ? 'RECEIPT_READ' : 'RECEIPT_READ_FAILED',
          outcome: read ? 'success' : 'failure',
          userId,
          resource,
          diff: read ? { read_route: { to: 'textract' }, pages: { to: reading.pages }, cost_usd: { to: cost } } : { reason: { to: first.StatusMessage ?? first.JobStatus } }
        }),
        endFlow(sql, flowId, read ? 'succeeded' : 'failed')
      ])
      .catch((error) => {
        if (!String(error?.message).includes('already collected')) throw error;
      });

    return { id, status: read ? 'READ' : 'FAILED', reading, error: read ? undefined : "Textract couldn't read this receipt. Enter the values by hand." };
  });
};

/** Marks a job failed when its result couldn't be fetched; false if a newer job has taken the receipt */
export const failExpense = (sql, id, jobId) => settleRead(sql, id, { to: 'FAILED', jobId });
