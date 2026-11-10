import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => Response.json({ error: 'Exception not found' }, { status: 404 });

/** Accepts an exception with a reason, or reopens it; the order is cleared once no blocking exception is left open */
export const PATCH = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const status = body?.status;
  const note = typeof body?.note === 'string' ? body.note.trim() : '';
  if (!['ACCEPTED', 'OPEN'].includes(status)) return Response.json({ error: 'status must be ACCEPTED or OPEN' }, { status: 400 });
  if (status === 'ACCEPTED' && (!note || note.length > 500)) return Response.json({ error: 'A reason of up to 500 characters is required' }, { status: 400 });

  const user = await getUser();
  const type = status === 'ACCEPTED' ? 'reports.accept' : 'reports.reopen';
  if (!hasPermission(user, 'reports.approve')) return deny(user, { type, permission: 'reports.approve', resource: { table: 'reports.exceptions', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [exception] = await sql`
    SELECT e.status, e.resolution_note, e.order_id, o.status AS order_status, e.check_id = (SELECT c.id FROM reports.checks c WHERE c.order_id = e.order_id ORDER BY c.ran_at DESC LIMIT 1) AS latest
    FROM reports.exceptions e JOIN reports.orders o ON o.id = e.order_id WHERE e.id = ${id}
  `;
  if (!exception) return notFound();
  if (!exception.latest) return Response.json({ error: 'A newer check has replaced this exception' }, { status: 409 });
  if (exception.order_status === 'SENT_TO_ERP') return Response.json({ error: 'This order has already been sent to the ERP' }, { status: 409 });
  if (exception.status === status) return Response.json({ error: `This exception is already ${status === 'OPEN' ? 'open' : 'accepted'}` }, { status: 409 });

  const accepted = status === 'ACCEPTED';
  await sql.transaction([
    sql`UPDATE reports.exceptions SET status = ${status}, resolution_note = ${accepted ? note : null}, resolved_by = ${accepted ? user.id : null}, resolved_at = CASE WHEN ${accepted} THEN now() END WHERE id = ${id}`,
    sql`
      UPDATE reports.orders o SET updated_at = now(), status = CASE WHEN EXISTS (
        SELECT 1 FROM reports.exceptions e WHERE e.order_id = o.id AND e.status = 'OPEN' AND e.severity = 'BLOCKING'
          AND e.check_id = (SELECT c.id FROM reports.checks c WHERE c.order_id = o.id ORDER BY c.ran_at DESC LIMIT 1)
      ) THEN 'EXCEPTIONS'::reports.order_status ELSE 'CLEARED'::reports.order_status END
      WHERE o.id = ${exception.order_id}
    `,
    ...auditAction(sql, user, {
      type,
      action: accepted ? 'EXCEPTION_ACCEPTED' : 'EXCEPTION_REOPENED',
      resource: { table: 'reports.exceptions', id },
      diff: { status: { from: exception.status, to: status }, resolution_note: { from: exception.resolution_note, to: accepted ? note : null } }
    })
  ]);
  return Response.json({ id, status });
};
