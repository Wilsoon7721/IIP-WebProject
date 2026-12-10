import { carryOver, checkOrder } from '@/app/admin/exception-reports/modules/engine';
import { logAudit } from '@/lib/audit';
import { randomUUID } from 'node:crypto';

/** The order's current documents with their lines, and the exceptions of its latest check */
export const loadOrderState = async (sql, orderId) => {
  const [current, previous] = await Promise.all([
    sql`
      SELECT d.id, d.kind::text AS kind, d.currency, to_char(d.shipment_month, 'YYYY-MM-DD') AS shipment_month, d.variation_text, d.seller_name,
        COALESCE((SELECT json_agg(l ORDER BY l.line_no) FROM reports.document_lines l WHERE l.document_id = d.id), '[]') AS lines
      FROM reports.documents d WHERE d.order_id = ${orderId} AND d.superseded_at IS NULL
    `,
    sql`
      SELECT e.type::text AS type, e.severity::text AS severity, e.field, e.expected, e.actual, e.status::text AS status, e.resolution_note, e.resolved_by, e.resolved_at,
        COALESCE(to_jsonb(pl), to_jsonb(sl), to_jsonb(rl)) AS item
      FROM reports.exceptions e
      LEFT JOIN reports.document_lines pl ON pl.id = e.po_line_id
      LEFT JOIN reports.document_lines sl ON sl.id = e.sc_line_id
      LEFT JOIN reports.document_lines rl ON rl.id = e.reorder_line_id
      WHERE e.check_id = (SELECT id FROM reports.checks WHERE order_id = ${orderId} ORDER BY ran_at DESC LIMIT 1)
    `
  ]);
  return { documents: Object.fromEntries(current.map((document) => [document.kind, document])), previous };
};

/** Locks the order for the transaction, and fails it if the order moved on since `version` was read */
export const orderGuard = (sql, orderId, version) => sql`SELECT (CASE WHEN status = 'SENT_TO_ERP' OR updated_at::text IS DISTINCT FROM ${version} THEN 'order changed' ELSE '0' END)::int FROM reports.orders WHERE id = ${orderId} FOR UPDATE`;
export const isOrderChanged = (error) => String(error?.message).includes('order changed');

/** Checks the documents, keeping earlier acceptances, and works out the order's status */
export const runCheck = (documents, previous) => {
  const result = checkOrder(documents);
  const checked = Boolean(documents.PO && documents.SC);
  const exceptions = carryOver(result.exceptions, previous).map((exception) => ({ id: randomUUID(), ...exception }));
  const open = exceptions.filter((exception) => exception.severity === 'BLOCKING' && exception.status === 'OPEN').length;
  return { result, checked, exceptions, open, status: checked ? (open ? 'EXCEPTIONS' : 'CLEARED') : 'AWAITING_SC', matchedPoLine: new Map(result.matches) };
};

/** The writes that record a check: line pairings, the check itself, its exceptions and the audit entry */
export const checkWrites = (sql, { orderId, flowId, userId, documents, check, skipKinds = [] }) => {
  const { result, checked, exceptions, open, matchedPoLine } = check;
  const checkId = randomUUID();
  return [
    ...['REORDER', 'SC']
      .filter((kind) => documents[kind] && documents.PO && !skipKinds.includes(kind))
      .flatMap((kind) => documents[kind].lines.map((line) => sql`UPDATE reports.document_lines SET matched_line_id = ${matchedPoLine.get(line.id) ?? null} WHERE id = ${line.id}`)),
    ...(checked
      ? [
        sql`
          INSERT INTO reports.checks (id, order_id, flow_id, reorder_document_id, po_document_id, sc_document_id, run_by, blocking_count, info_count)
          VALUES (${checkId}, ${orderId}, ${flowId}, ${documents.REORDER?.id ?? null}, ${documents.PO.id}, ${documents.SC.id}, ${userId}, ${result.blocking}, ${result.info})
        `,
        sql`
          INSERT INTO reports.exceptions (id, check_id, order_id, type, severity, field, reorder_line_id, po_line_id, sc_line_id, expected, actual, message, status, resolution_note, resolved_by, resolved_at)
          SELECT id, check_id, order_id, type, severity, field, reorder_line_id, po_line_id, sc_line_id, expected, actual, message, status, resolution_note, resolved_by, resolved_at
          FROM json_populate_recordset(null::reports.exceptions, ${JSON.stringify(exceptions.map((exception) => ({ ...exception, check_id: checkId, order_id: orderId })))}::json)
        `,
        logAudit(sql, { flowId, action: 'CHECK_RUN', userId, resource: { table: 'reports.orders', id: orderId }, diff: { blocking: { to: result.blocking }, info: { to: result.info }, still_open: { to: open } } })
      ]
      : [])
  ];
};
