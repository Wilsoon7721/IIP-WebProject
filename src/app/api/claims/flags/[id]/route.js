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
  const [flag] = await sql`SELECT f.status, f.resolution_note, f.run_id FROM claims.flags f WHERE f.id = ${id}`;
  if (!flag) return notFound();

  // The run is locked first; the next statement then sees any change committed while waiting and stops the transaction on a conflict
  const accepted = status !== 'OPEN';
  const conflict = await sql
    .transaction([
      sql`SELECT 1 FROM claims.runs WHERE id = ${flag.run_id} FOR UPDATE`,
      sql`
        SELECT (CASE
          WHEN r.status = 'CLOSED' THEN 'conflict: This run is closed'
          WHEN f.check_id IS DISTINCT FROM (SELECT c.id FROM claims.checks c WHERE c.run_id = r.id ORDER BY c.ran_at DESC LIMIT 1) THEN 'conflict: A newer check has replaced this flag'
          WHEN f.status = ${status} THEN 'conflict: This flag is already ' || lower(${status})
          WHEN f.status IS DISTINCT FROM ${flag.status}::claims.flag_status OR f.resolution_note IS DISTINCT FROM ${flag.resolution_note} THEN 'conflict: Someone else changed this flag. Reload the page to see it'
          ELSE '0' END)::int
        FROM claims.flags f JOIN claims.runs r ON r.id = f.run_id WHERE f.id = ${id}
      `,
      sql`UPDATE claims.flags SET status = ${status}, resolution_note = ${accepted ? note : null}, resolved_by = ${accepted ? user.id : null}, resolved_at = CASE WHEN ${accepted} THEN now() END WHERE id = ${id}`,
      sql`
        UPDATE claims.runs r SET status = CASE
          WHEN EXISTS (SELECT 1 FROM claims.receipts x WHERE x.run_id = r.id AND x.read_status = 'READING') THEN 'READING'::claims.run_status
          WHEN EXISTS (
            SELECT 1 FROM claims.flags f WHERE f.run_id = r.id AND f.status = 'OPEN' AND f.severity <> 'INFO'
              AND f.check_id = (SELECT c.id FROM claims.checks c WHERE c.run_id = r.id ORDER BY c.ran_at DESC LIMIT 1)
          ) OR EXISTS (
            SELECT 1 FROM claims.receipts x WHERE x.run_id = r.id AND GREATEST(x.uploaded_at, x.read_at) > (SELECT max(c.ran_at) FROM claims.checks c WHERE c.run_id = r.id)
          ) THEN 'NEEDS_REVIEW'::claims.run_status
          ELSE 'CLEARED'::claims.run_status END
        WHERE r.id = ${flag.run_id}
      `,
      ...auditAction(sql, user, {
        type,
        action: { ACCEPTED: 'CLAIM_FLAG_ACCEPTED', IGNORED: 'CLAIM_FLAG_IGNORED', OPEN: 'CLAIM_FLAG_REOPENED' }[status],
        resource,
        diff: { status: { from: flag.status, to: status }, resolution_note: { from: flag.resolution_note, to: accepted ? note : null } }
      })
    ])
    .then(
      () => null,
      (error) => {
        const message = String(error?.message ?? '').match(/"conflict: ([^"]+)"/)?.[1];
        if (!message) throw error;

        return message;
      }
    );
  if (conflict) return Response.json({ error: conflict }, { status: 409 });

  return Response.json({ id, status });
};
