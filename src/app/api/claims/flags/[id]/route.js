import { UUID } from '@/app/admin/expense-claims/modules/aws';
import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const notFound = () => Response.json({ error: 'Flag not found' }, { status: 404 });

/** Accepts or ignores a flag with a reason or reopens it */
export const PATCH = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const status = body?.status;
  const note = typeof body?.note === 'string' ? body.note.trim() : '';
  if (!['ACCEPTED', 'IGNORED', 'OPEN'].includes(status)) return Response.json({ error: 'status must be ACCEPTED, IGNORED or OPEN' }, { status: 400 });
  if (status !== 'OPEN' && (!note || note.length > 500)) return Response.json({ error: 'A reason of up to 500 characters is required' }, { status: 400 });

  const user = await getUser();
  const type = { ACCEPTED: 'claims.accept', IGNORED: 'claims.ignore', OPEN: 'claims.reopen' }[status];
  const resource = { table: 'claims.flags', id };
  if (!hasPermission(user, 'claims.approve')) return deny(user, { type, permission: 'claims.approve', resource });

  const sql = neon(process.env.DATABASE_URL);
  const [flag] = await sql`
    SELECT f.status, f.resolution_note, f.run_id, r.status AS run_status, f.check_id = (SELECT c.id FROM claims.checks c WHERE c.run_id = f.run_id ORDER BY c.ran_at DESC LIMIT 1) AS latest
    FROM claims.flags f JOIN claims.runs r ON r.id = f.run_id WHERE f.id = ${id}
  `;
  if (!flag) return notFound();
  if (!flag.latest) return Response.json({ error: 'A newer check has replaced this flag' }, { status: 409 });
  if (flag.run_status === 'CLOSED') return Response.json({ error: 'This run is closed' }, { status: 409 });
  if (flag.status === status) return Response.json({ error: `This flag is already ${status.toLowerCase()}` }, { status: 409 });

  const accepted = status !== 'OPEN';
  await sql.transaction([
    sql`UPDATE claims.flags SET status = ${status}, resolution_note = ${accepted ? note : null}, resolved_by = ${accepted ? user.id : null}, resolved_at = CASE WHEN ${accepted} THEN now() END WHERE id = ${id}`,
    sql`
      UPDATE claims.runs r SET status = CASE WHEN EXISTS (
        SELECT 1 FROM claims.flags f WHERE f.run_id = r.id AND f.status = 'OPEN' AND f.severity <> 'INFO'
          AND f.check_id = (SELECT c.id FROM claims.checks c WHERE c.run_id = r.id ORDER BY c.ran_at DESC LIMIT 1)
      ) THEN 'NEEDS_REVIEW'::claims.run_status ELSE 'CLEARED'::claims.run_status END
      WHERE r.id = ${flag.run_id}
    `,
    ...auditAction(sql, user, {
      type,
      action: { ACCEPTED: 'CLAIM_FLAG_ACCEPTED', IGNORED: 'CLAIM_FLAG_IGNORED', OPEN: 'CLAIM_FLAG_REOPENED' }[status],
      resource,
      diff: { status: { from: flag.status, to: status }, resolution_note: { from: flag.resolution_note, to: accepted ? note : null } }
    })
  ]);
  return Response.json({ id, status });
};
