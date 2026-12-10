import { readUpload, REPORT_TYPES, reportPrefix, storage, withAwsSession } from '@/app/admin/expense-claims/modules/aws';
import { sheetDate, toAmount } from '@/app/admin/expense-claims/modules/values';
import { endFlow, logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { openXlsx, readCsv } from '@/lib/sheets';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

const ROLES = [
  ['gstAmount', /\bGST\b/],
  ['approvalDate', /APPROV/],
  ['receiptDate', /RECEIPT\s*DATE|TRANS(ACTION)?\s*DATE|EXPENSE\s*DATE|INVOICE\s*DATE|^DATE$/],
  ['staffId', /(STAFF|EMPLOYEE|EMP)\.?\s*(ID|NO|CODE|NUMBER)/],
  ['staffName', /(STAFF|EMPLOYEE|EMP)\.?\s*NAME|^NAME$/],
  ['claimCode', /CLAIM\s*(CODE|TYPE)|EXPENSE\s*(CODE|TYPE)|^CODE$/],
  ['claimRef', /CLAIM\s*(REF|NO\b|NUMBER|#)|^REF(ERENCE)?\s*(NO)?\.?$/],
  ['attachmentName', /ATTACH|FILE\s*NAME/],
  ['claimName', /CLAIM\s*(NAME|ITEM|DESC)|ITEM\s*NAME|DESCRIPTION|^ITEM$/],
  ['amount', /AMOUNT|AMT|TOTAL/]
];
// Column sizes in claims.claim_items, checked before the report is stored so the insert can't fail on them
const LIMITS = { staffId: ['staff ID', 50], staffName: ['staff name', 255], claimName: ['claim name', 255], claimCode: ['claim code', 50], claimRef: ['claim reference', 100], attachmentName: ['attachment name', 255] };
const MAX_AMOUNT = 1e12;
const roleOf = (header) =>
  ROLES.find(([, pattern]) =>
    pattern.test(
      String(header ?? '')
        .trim()
        .toUpperCase()
    )
  )?.[0] ?? null;

/** Claim rows from the InfoTech Claim Group Detail Report, found by header names */
const parseReport = (extension, body) => {
  const isHeader = (row) => {
    const roles = row.map(roleOf);
    return roles.includes('claimRef') && roles.includes('amount');
  };
  // Worksheets are read one at a time, stopping at the first with the claims table
  let rows;
  try {
    const sheets = extension === 'csv' ? [{ read: () => readCsv(body) }] : openXlsx(body);
    for (const sheet of sheets) {
      const read = sheet.read();
      if (!read.some(isHeader)) continue;

      rows = read;
      break;
    }
  } catch {
    return { error: "This report couldn't be opened. Check that it opens in Excel, then upload it again." };
  }
  if (!rows) return { error: 'No claim reference and amount columns were found on any sheet. Is this the Claim Group Detail Report?' };

  const headerIndex = rows.findIndex(isHeader);

  const columns = {};
  rows[headerIndex].forEach((title, column) => {
    const role = roleOf(title);
    if (role && columns[role] == null) columns[role] = column;
  });
  const cell = (row, role) => (columns[role] == null ? '' : String(row[columns[role]] ?? '').trim());

  // Blank and total rows are skipped; a claim whose amount can't be read stops the import rather than vanishing from the run
  const claims = rows
    .slice(headerIndex + 1)
    .map((row, index) => ({ row, number: headerIndex + index + 2 }))
    .filter(({ row }) => cell(row, 'claimRef') && !/\bTOTAL\b/i.test(cell(row, 'claimRef')));
  const unreadable = claims.filter(({ row }) => toAmount(cell(row, 'amount')) == null || (cell(row, 'gstAmount') && toAmount(cell(row, 'gstAmount')) == null));
  if (unreadable.length)
    return {
      error: `These claims have an amount or GST that isn't a number: ${unreadable.slice(0, 5).map(({ row, number }) => `row ${number} (${cell(row, 'claimRef')}: "${cell(row, 'amount') || 'blank'}")`).join(', ')}${
        unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : ''
      }. Fix them in the report, then upload it again.`
    };

  const items = claims
    .map(({ row, number }) => ({
      rowNumber: number,
      staffId: cell(row, 'staffId').toUpperCase() || null,
      staffName: cell(row, 'staffName') || null,
      claimName: cell(row, 'claimName') || null,
      claimCode: cell(row, 'claimCode').toUpperCase() || null,
      claimRef: cell(row, 'claimRef').toUpperCase(),
      receiptDate: sheetDate(cell(row, 'receiptDate')),
      approvalDate: sheetDate(cell(row, 'approvalDate')),
      amount: toAmount(cell(row, 'amount')),
      gstAmount: toAmount(cell(row, 'gstAmount')) ?? 0,
      attachmentName: cell(row, 'attachmentName') || null
    }));

  const oversized = items.flatMap((item) => [
    ...Object.entries(LIMITS).filter(([key, [, max]]) => (item[key]?.length ?? 0) > max).map(([key, [label, max]]) => `row ${item.rowNumber}: the ${label} is over ${max} characters`),
    ...(Math.abs(item.amount) >= MAX_AMOUNT || Math.abs(item.gstAmount) >= MAX_AMOUNT ? [`row ${item.rowNumber}: the amount is too large`] : [])
  ]);
  if (oversized.length) return { error: `Some claims can't be stored: ${oversized.slice(0, 5).join('; ')}${oversized.length > 5 ? ` and ${oversized.length - 5} more` : ''}.` };

  const missing = ['staffId', 'receiptDate', 'gstAmount'].filter((role) => columns[role] == null);
  if (!items.length) return { error: 'The report has headers but no claim rows.' };

  return { items, missing };
};

/** Starts a run from a report */
export const POST = async (request) => {
  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.run', permission: 'claims.review' });
  if (!storage.configured) return Response.json({ error: 'Receipt storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

  const form = await request.formData().catch(() => null);
  const upload = await readUpload(form?.get('report'), REPORT_TYPES);
  if (upload.error) return upload.error;

  const report = parseReport(upload.extension, upload.body);
  if (report.error) return Response.json({ error: report.error }, { status: 422 });

  const id = randomUUID();
  const key = `${reportPrefix(id)}report.${upload.extension}`;
  const resource = { table: 'claims.runs', id };
  const sql = neon(process.env.DATABASE_URL);
  return withAwsSession(sql, user, { type: 'claims.run', prefix: reportPrefix(id), resource }, async ({ flowId, s3 }) => {
    await s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: upload.body, ContentType: upload.type.mime }));
    const [run] = await sql.transaction([
      sql`INSERT INTO claims.runs (id, created_by, flow_id, report_file_name, report_storage_key, claim_count) VALUES (${id}, ${user.id}, ${flowId}, ${upload.fileName}, ${key}, ${report.items.length}) RETURNING number`,
      sql`
        INSERT INTO claims.claim_items (run_id, row_number, staff_id, staff_name, claim_name, claim_code, claim_ref, receipt_date, approval_date, amount, gst_amount, attachment_name)
        SELECT ${id}, x."rowNumber", x."staffId", x."staffName", x."claimName", x."claimCode", x."claimRef", x."receiptDate", x."approvalDate", x.amount, x."gstAmount", x."attachmentName"
        FROM jsonb_to_recordset(${
        JSON.stringify(report.items)
      }::jsonb) AS x("rowNumber" int, "staffId" text, "staffName" text, "claimName" text, "claimCode" text, "claimRef" text, "receiptDate" date, "approvalDate" date, amount numeric, "gstAmount" numeric, "attachmentName" text)
      `,
      logAudit(sql, { flowId, action: 'CLAIM_RUN_STARTED', userId: user.id, resource, diff: { report: { to: upload.fileName }, claims: { to: report.items.length } } }),
      endFlow(sql, flowId, 'succeeded')
    ]);
    const items = await sql`
      SELECT id, row_number, staff_id, staff_name, claim_name, claim_code, claim_ref, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, amount::float, gst_amount::float, attachment_name
      FROM claims.claim_items WHERE run_id = ${id} ORDER BY row_number
    `;
    return Response.json({ id, number: run[0].number, items, missingColumns: report.missing }, { status: 201 });
  }).catch(() => Response.json({ error: "The report couldn't be stored. Please try again." }, { status: 502 }));
};
