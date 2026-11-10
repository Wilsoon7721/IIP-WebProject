import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marks a cleared order as sent to the ERP; a stub until the ERP integration exists */
export const POST = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Order not found' }, { status: 404 });

  const user = await getUser();
  if (!hasPermission(user, 'reports.approve')) return deny(user, { type: 'reports.erp', permission: 'reports.approve', resource: { table: 'reports.orders', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [order] = await sql`SELECT status FROM reports.orders WHERE id = ${id}`;
  if (!order) return Response.json({ error: 'Order not found' }, { status: 404 });
  if (order.status !== 'CLEARED') return Response.json({ error: 'Only cleared orders can be sent to the ERP' }, { status: 409 });

  await sql.transaction([
    sql`UPDATE reports.orders SET status = 'SENT_TO_ERP', updated_at = now() WHERE id = ${id} AND status = 'CLEARED'`,
    ...auditAction(sql, user, { type: 'reports.erp', action: 'ORDER_SENT_TO_ERP', resource: { table: 'reports.orders', id }, diff: { status: { from: order.status, to: 'SENT_TO_ERP' } } })
  ]);
  return Response.json({ id, status: 'SENT_TO_ERP' });
};
