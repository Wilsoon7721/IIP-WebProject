import { notifications, storage, UUID } from '@/app/admin/expense-claims/modules/aws';
import { collectExpense, failExpense } from '@/app/admin/expense-claims/modules/expense';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Receipt reading progress for a run, for the background task bar */
export const GET = async (_request, { params }) => {
  await connection();
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Run not found' }, { status: 404 });

  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.read', permission: 'claims.review', resource: { table: 'claims.runs', id } });

  const sql = neon(process.env.DATABASE_URL);
  const receipts = await sql`
    SELECT r.id, r.read_status::text AS status, r.reading, r.read_flow_id, r.textract_job_id, to_char(r.file_date, 'YYYY-MM-DD') AS file_date,
      NOT coalesce(f.started_at > now() - interval '3 minutes', false) AS overdue
    FROM claims.receipts r LEFT JOIN observatory.flows f ON f.id = r.read_flow_id WHERE r.run_id = ${id}
  `;
  const settled = await Promise.all(
    receipts.map(async (receipt) => {
      if (receipt.status !== 'READING' || !receipt.textract_job_id || !storage.configured || (notifications.configured && !receipt.overdue)) return receipt;

      // A failure only counts if it ended this job; a newer job keeps the receipt reading
      const result = await collectExpense(sql, receipt, user.id).catch(async () => {
        if (await failExpense(sql, receipt.id, receipt.textract_job_id)) return { status: 'FAILED' };

        const [current] = await sql`SELECT read_status::text AS status, reading FROM claims.receipts WHERE id = ${receipt.id}`;
        return current ?? { status: 'FAILED' };
      });
      return { ...receipt, status: result.status, reading: result.reading ?? receipt.reading };
    })
  );

  const reading = settled.filter((receipt) => receipt.status === 'READING').length;
  if (reading) return Response.json({ status: 'running', done: settled.length - reading, total: settled.length });

  const toCheck = settled.reduce((count, receipt) => count + (receipt.reading ? receipt.reading.fields.filter((field) => field.route !== 'accept').length : 4), 0);
  return Response.json({ status: 'done', done: settled.length, total: settled.length, detail: toCheck ? `${plural(toCheck, 'value')} to check by hand` : 'Ready to check' });
};
