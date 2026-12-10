import { checkWrites, isOrderChanged, loadOrderState, orderGuard, runCheck } from '@/app/admin/exception-reports/modules/check';
import { toNumber } from '@/app/admin/exception-reports/modules/numbers';
import { logAudit, startFlow } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = { quantity: 3, unit_price: 4 };
const notFound = () => Response.json({ error: 'Line not found' }, { status: 404 });

/** Sets a value as written on the document, then checks the order again */
export const PATCH = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const field = body?.field;
  const value = toNumber(body?.value);
  if (!(field in FIELDS)) return Response.json({ error: 'field must be quantity or unit_price' }, { status: 400 });
  if (value == null || value < 0 || value >= 1e9) return Response.json({ error: 'Enter the number as written on the document' }, { status: 400 });

  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.correct', permission: 'reports.review', resource: { table: 'reports.document_lines', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [line] = await sql`
    SELECT l.quantity, l.unit_price, d.order_id, d.kind::text AS kind, d.superseded_at, o.status::text AS order_status, o.updated_at::text AS order_version
    FROM reports.document_lines l JOIN reports.documents d ON d.id = l.document_id JOIN reports.orders o ON o.id = d.order_id WHERE l.id = ${id}
  `;
  if (!line) return notFound();
  if (line.superseded_at) return Response.json({ error: 'A newer revision has replaced this document' }, { status: 409 });
  if (line.order_status === 'SENT_TO_ERP') return Response.json({ error: 'This order has already been sent to the ERP' }, { status: 409 });

  const rounded = Math.round(value * 10 ** FIELDS[field]) / 10 ** FIELDS[field];
  const { documents, previous } = await loadOrderState(sql, line.order_id);
  documents[line.kind].lines = documents[line.kind].lines.map((saved) => (saved.id === id ? { ...saved, [field]: rounded } : saved));
  const check = runCheck(documents, previous);
  const flow = startFlow(sql, 'reports.correct', { userId: user.id, parentFlowId: user.parent_flow_id, status: 'succeeded' });

  const written = await sql
    .transaction([
      orderGuard(sql, line.order_id, line.order_version),
      flow.query,
      field === 'quantity' ? sql`UPDATE reports.document_lines SET quantity = ${rounded} WHERE id = ${id}` : sql`UPDATE reports.document_lines SET unit_price = ${rounded} WHERE id = ${id}`,
      logAudit(sql, {
        flowId: flow.id,
        action: 'LINE_CORRECTED',
        userId: user.id,
        resource: { table: 'reports.document_lines', id },
        diff: { [field]: { from: line[field] == null ? null : Number(line[field]), to: rounded }, document: { to: line.kind } }
      }),
      sql`UPDATE reports.orders SET status = ${check.status}, updated_at = now() WHERE id = ${line.order_id}`,
      ...checkWrites(sql, { orderId: line.order_id, flowId: flow.id, userId: user.id, documents, check })
    ])
    .then(() => true, (error) => {
      if (isOrderChanged(error)) return false;

      throw error;
    });
  if (!written) return Response.json({ error: 'This order changed while you were correcting it. Reload the page and try again.' }, { status: 409 });

  return Response.json({ id, field, value: rounded, status: check.status, open: check.open });
};
