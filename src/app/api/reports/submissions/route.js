import { checkWrites, isOrderChanged, loadOrderState, orderGuard, runCheck } from '@/app/admin/exception-reports/modules/check';
import { logAudit, startFlow } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PO_NUMBER = /^[\w-]{1,40}$/;
const KIND_ORDER = ['PO', 'REORDER', 'SC'];
const bad = (error, status = 400) => Response.json({ error }, { status });

const round = (value, places) => (value == null ? null : Math.round(Number(value) * 10 ** places) / 10 ** places);

/** A reading's lines, rounded to the stored column precision */
const linesOf = (reading) =>
  reading.lines.map((line) => ({
    id: randomUUID(),
    line_no: line.lineNo,
    ...line.value,
    quantity: round(line.value.quantity, 3),
    unit_price: round(line.value.unit_price, 4),
    description: line.value.description || line.value.grade || `Line ${line.lineNo}`
  }));

/** Saves documents onto their order as read, then runs the check. Doubtful values are raised on the report */
export const POST = async (request) => {
  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.submit', permission: 'reports.review' });

  const body = await request.json().catch(() => null);
  const poNumber = String(body?.poNumber ?? '').trim();
  const submitted = Array.isArray(body?.uploads) ? body.uploads : [];
  if (!PO_NUMBER.test(poNumber)) return bad('A valid PO number is required');
  if (!submitted.length || submitted.length > 3 || !submitted.every((upload) => UUID.test(upload?.id ?? ''))) return bad('Between one and three uploads are required');

  const sql = neon(process.env.DATABASE_URL);
  const uploads = await sql`SELECT id, kind::text AS kind, file_name, reading, document_id FROM reports.uploads WHERE id = ANY(${submitted.map((upload) => upload.id)}::uuid[])`;
  if (uploads.length !== submitted.length) return bad('Upload not found', 404);
  if (new Set(uploads.map((upload) => upload.kind)).size !== uploads.length) return bad('Only one document of each kind can be saved at a time');

  // A repeat of a save that already went through, say after a reload, gets the saved result back
  if (uploads.every((upload) => upload.document_id)) {
    const [saved] = await sql`
      SELECT o.status::text AS status, c.blocking_count, c.info_count, (SELECT count(*)::int FROM reports.exceptions e WHERE e.check_id = c.id AND e.severity = 'BLOCKING' AND e.status = 'OPEN') AS open,
        (SELECT count(*)::int FROM reports.exceptions e WHERE e.check_id = c.id AND e.status = 'ACCEPTED') AS accepted,
        (SELECT count(*)::int FROM reports.document_lines l JOIN reports.documents p ON p.id = l.document_id WHERE p.order_id = o.id AND p.kind = 'PO' AND p.superseded_at IS NULL) AS lines
      FROM reports.orders o LEFT JOIN LATERAL (SELECT * FROM reports.checks WHERE order_id = o.id ORDER BY ran_at DESC LIMIT 1) c ON true
      WHERE o.po_number = ${poNumber}
        AND (SELECT count(*) FROM reports.documents d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.id = ANY(${uploads.map((upload) => upload.document_id)}::uuid[])) = ${uploads.length}
    `;
    if (saved)
      return Response.json({ poNumber, status: saved.status, checked: saved.blocking_count != null, blocking: saved.blocking_count ?? 0, open: saved.open, info: saved.info_count ?? 0, accepted: saved.accepted, lines: saved.lines });
  }

  for (const upload of uploads) {
    if (upload.document_id) return bad(`${upload.file_name} has already been saved`, 409);
    if (!upload.reading || upload.reading.error) return bad(`${upload.file_name} couldn't be read, so it can't be saved`);
    if (upload.reading.poNumber && upload.reading.poNumber !== poNumber) return bad(`${upload.file_name} is for PO ${upload.reading.poNumber}, not PO ${poNumber}`);
  }

  const [order] = await sql`SELECT id, status::text AS status, supplier_name, updated_at::text AS version FROM reports.orders WHERE po_number = ${poNumber}`;
  if (order?.status === 'SENT_TO_ERP') return bad('This order has already been sent to the ERP', 409);

  const [{ documents, previous }, revisions] = order
    ? await Promise.all([loadOrderState(sql, order.id), sql`SELECT kind::text AS kind, max(revision)::int AS revision FROM reports.documents WHERE order_id = ${order.id} GROUP BY kind`])
    : [{ documents: {}, previous: [] }, []];

  const orderId = order?.id ?? randomUUID();
  const saved = uploads
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
    .map((upload) => {
      const { reading } = upload;
      const document = {
        id: randomUUID(),
        kind: upload.kind,
        revision: (revisions.find((row) => row.kind === upload.kind)?.revision ?? 0) + 1,
        currency: reading.currency,
        shipment_month: reading.shipmentMonth,
        variation_text: reading.variationText,
        seller_name: reading.party,
        lines: linesOf(reading)
      };
      documents[upload.kind] = document;
      return { upload, document };
    });

  const check = runCheck(documents, previous);
  const { result, status, open, matchedPoLine } = check;
  const party = (kind) => saved.find(({ upload }) => upload.kind === kind)?.upload.reading.party;
  const supplier = order?.supplier_name ?? party('PO') ?? party('SC') ?? party('REORDER') ?? 'Unknown supplier';
  const flow = startFlow(sql, 'reports.submit', { userId: user.id, parentFlowId: user.parent_flow_id, status: 'succeeded' });

  const written = await sql.transaction([
    ...(order ? [orderGuard(sql, order.id, order.version)] : []),
    flow.query,
    order
      ? sql`UPDATE reports.orders SET status = ${status}, updated_at = now() WHERE id = ${orderId}`
      : sql`INSERT INTO reports.orders (id, po_number, supplier_name, status, created_by) VALUES (${orderId}, ${poNumber}, ${supplier.slice(0, 255)}, ${status}, ${user.id})`,
    ...saved.flatMap(({ upload, document }) => [
      sql`UPDATE reports.documents SET superseded_at = now() WHERE order_id = ${orderId} AND kind = ${upload.kind} AND superseded_at IS NULL`,
      sql`
        INSERT INTO reports.documents (id, order_id, kind, revision, reference, seller_name, currency, shipment_text, shipment_month, variation_text, file_name, uploaded_by)
        VALUES (${document.id}, ${orderId}, ${upload.kind}, ${document.revision}, ${upload.reading.reference}, ${upload.kind === 'SC' ? upload.reading.party : null}, ${document.currency},
          ${upload.reading.shipmentText}, ${document.shipment_month}, ${document.variation_text}, ${upload.file_name}, ${user.id})
      `,
      sql`
        INSERT INTO reports.document_lines SELECT * FROM json_populate_recordset(null::reports.document_lines, ${
        JSON.stringify(document.lines.map((line) => ({ ...line, document_id: document.id, matched_line_id: matchedPoLine.get(line.id) ?? null })))
      }::json)
      `,
      sql`UPDATE reports.uploads SET document_id = ${document.id} WHERE id = ${upload.id}`
    ]),
    ...checkWrites(sql, { orderId, flowId: flow.id, userId: user.id, documents, check, skipKinds: saved.map(({ upload }) => upload.kind) }),
    logAudit(sql, {
      flowId: flow.id,
      action: 'ORDER_DOCUMENTS_SAVED',
      userId: user.id,
      resource: { table: 'reports.orders', id: orderId },
      diff: {
        documents: { to: saved.map(({ upload }) => upload.kind).join(', ') },
        status: { from: order?.status ?? null, to: status }
      }
    })
  ]).then(() => true, (error) => {
    if (isOrderChanged(error)) return false;

    throw error;
  });
  if (!written) return bad(`PO ${poNumber} changed while these documents were being saved. Try again.`, 409);

  return Response.json(
    { poNumber, status, checked: check.checked, blocking: result.blocking, open, info: result.info, accepted: check.exceptions.filter((exception) => exception.status === 'ACCEPTED').length, lines: documents.PO?.lines.length ?? 0 },
    { status: 201 }
  );
};
