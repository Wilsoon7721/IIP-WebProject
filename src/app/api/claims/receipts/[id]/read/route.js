import { notifications, PAGE_COST_USD, receiptPrefix, storage, UUID, withAwsSession } from '@/app/admin/expense-claims/modules/aws';
import { collectExpense, failExpense, lockRunOf, settleRead } from '@/app/admin/expense-claims/modules/expense';
import { logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { StartExpenseAnalysisCommand } from '@aws-sdk/client-textract';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const notFound = () => Response.json({ error: 'Receipt not found' }, { status: 404 });

/** Starts a Textract expense job, unless this month's paid reading cap is reached */
export const POST = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const resource = { table: 'claims.receipts', id };
  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.read', permission: 'claims.review', resource });
  if (!storage.configured) return Response.json({ error: 'Receipt storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

  const sql = neon(process.env.DATABASE_URL);
  const [[receipt], [budget]] = await Promise.all([
    sql`SELECT r.storage_key, r.read_status::text AS read_status, run.status AS run_status FROM claims.receipts r JOIN claims.runs run ON run.id = r.run_id WHERE r.id = ${id}`,
    sql`
      SELECT COALESCE((SELECT value::float FROM claims.settings WHERE key = 'ocr_monthly_cap_usd'), 10) AS cap,
        COALESCE((SELECT sum(ocr_cost_usd)::float FROM claims.receipts WHERE read_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore'), 0) AS spent
    `
  ]);
  if (!receipt) return notFound();
  if (receipt.run_status === 'CLOSED') return Response.json({ error: 'This run is closed' }, { status: 409 });
  if (receipt.read_status === 'READING') return Response.json({ id, status: 'READING' }, { status: 202 });
  if (budget.spent + PAGE_COST_USD > budget.cap)
    return Response.json({ error: `This month's paid reading limit of US$${budget.cap.toFixed(2)} is used up. Enter the values by hand, or ask Finance to raise the limit.`, code: 'CAP_REACHED' }, { status: 409 });

  // Claiming the receipt also holds its run back from clearing until it's read and checked again
  const [, [claimed]] = await sql.transaction([
    lockRunOf(sql, id),
    sql`
      WITH claimed AS (UPDATE claims.receipts SET read_status = 'READING', textract_job_id = NULL WHERE id = ${id} AND read_status <> 'READING' RETURNING id, run_id),
        held AS (UPDATE claims.runs SET status = 'READING' WHERE id IN (SELECT run_id FROM claimed) AND status <> 'CLOSED')
      SELECT id FROM claimed
    `
  ]);
  if (!claimed) return Response.json({ id, status: 'READING' }, { status: 202 });

  return withAwsSession(sql, user, { type: 'claims.read', prefix: receiptPrefix(id), resource }, async ({ flowId, textract }) => {
    const { JobId } = await textract.send(
      new StartExpenseAnalysisCommand({
        DocumentLocation: { S3Object: { Bucket: storage.bucket, Name: receipt.storage_key } },
        ClientRequestToken: flowId,
        JobTag: flowId,
        ...(notifications.configured && { NotificationChannel: notifications.channel })
      })
    );
    await sql.transaction([
      sql`UPDATE claims.receipts SET textract_job_id = ${JobId}, read_flow_id = ${flowId} WHERE id = ${id} AND read_status = 'READING' AND textract_job_id IS NULL`,
      logAudit(sql, { flowId, action: 'RECEIPT_READ_STARTED', userId: user.id, resource })
    ]);
    return Response.json({ id, status: 'READING' }, { status: 202 });
  }).catch(async (error) => {
    await settleRead(sql, id, { to: receipt.read_status, jobId: null });
    const unreadable = ['UnsupportedDocumentException', 'BadDocumentException', 'DocumentTooLargeException'].includes(error?.name);
    return Response.json({ error: unreadable ? "Textract can't read this file. Enter the values by hand." : "Textract couldn't read this receipt. Please try again." }, { status: unreadable ? 422 : 502 });
  });
};

/** A receipt's reading state. With SNS set up, AWS is only asked once a notification looks overdue */
export const GET = async (request, { params }) => {
  await connection();
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.read', permission: 'claims.review', resource: { table: 'claims.receipts', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [receipt] = await sql`
    SELECT r.id, r.read_status::text AS read_status, r.read_route::text AS read_route, r.reading, r.read_flow_id, r.textract_job_id, to_char(r.file_date, 'YYYY-MM-DD') AS file_date,
      coalesce(f.started_at > now() - interval '3 minutes', false) AS recent
    FROM claims.receipts r LEFT JOIN observatory.flows f ON f.id = r.read_flow_id WHERE r.id = ${id}
  `;
  if (!receipt) return notFound();

  const asTask = new URL(request.url).searchParams.has('bar');
  const answer = (result) =>
    Response.json(
      asTask
        ? {
          status: { READING: 'running', READ: 'done', FAILED: 'failed' }[result.status] ?? 'done',
          done: result.status === 'READING' ? 0 : 1,
          total: 1,
          detail: result.status === 'FAILED' ? (result.error ?? "Textract couldn't read it.") : result.status === 'READ' ? 'Read. Check the run again to use it.' : null
        }
        : result
    );
  if (receipt.read_status !== 'READING' || !receipt.textract_job_id) return answer({ id, status: receipt.read_status, route: receipt.read_route, reading: receipt.reading });
  if ((notifications.configured && receipt.recent) || !storage.configured) return answer({ id, status: 'READING' });

  return collectExpense(sql, receipt, user.id)
    .then((result) => answer({ ...result, route: result.status === 'READ' ? 'textract' : receipt.read_route }))
    .catch(async () => {
      if (await failExpense(sql, id, receipt.textract_job_id)) return Response.json({ id, status: 'FAILED', error: "Textract couldn't read this receipt. Please try again." }, { status: 502 });

      return answer({ id, status: 'READING' });
    });
};
