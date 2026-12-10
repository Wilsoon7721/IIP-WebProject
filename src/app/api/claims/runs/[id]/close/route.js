import { UUID } from '@/app/admin/expense-claims/modules/aws';
import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

/** Closes a cleared run so it can't be changed */
export const POST = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Run not found' }, { status: 404 });

  const resource = { table: 'claims.runs', id };
  const user = await getUser();
  if (!hasPermission(user, 'claims.approve')) return deny(user, { type: 'claims.close', permission: 'claims.approve', resource });

  const sql = neon(process.env.DATABASE_URL);
  const [run] = await sql`SELECT status FROM claims.runs WHERE id = ${id}`;
  if (!run) return Response.json({ error: 'Run not found' }, { status: 404 });
  if (run.status !== 'CLEARED') return Response.json({ error: run.status === 'CLOSED' ? 'This run is already closed' : 'Accept or fix every open flag before closing the run' }, { status: 409 });

  await sql.transaction([
    sql`UPDATE claims.runs SET status = 'CLOSED', closed_at = now(), closed_by = ${user.id} WHERE id = ${id} AND status = 'CLEARED'`,
    ...auditAction(sql, user, { type: 'claims.close', action: 'CLAIM_RUN_CLOSED', resource, diff: { status: { from: run.status, to: 'CLOSED' } } })
  ]);
  return Response.json({ id, status: 'CLOSED' });
};
