import { carryOver, checkOrder } from '@/app/admin/exception-reports/modules/engine';
import { logAudit, startFlow } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PO_NUMBER = /^[\w-]{1,40}$/;
const NUMBER = /^\d[\d,]*(\.\d+)?$/;
const KIND_ORDER = ['PO', 'REORDER', 'SC'];
const bad = (error, status = 400) => Response.json({ error }, { status });

const round = (value, places) => (value == null ? null : Math.round(Number(value) * 10 ** places) / 10 ** places);

/** Applies checked values over what was read, rounded to the stored column precision */
const linesWithCorrections = (reading, corrections) =>
  reading.lines.map((line) => {
    const value = { ...line.value };
    const typed = (key) => corrections?.[`line-${line.lineNo}-${key}`];
    if (NUMBER.test(typed('quantity') ?? '')) value.quantity = Number(typed('quantity').replaceAll(',', ''));
    if (NUMBER.test(typed('price') ?? '')) value.unit_price = Number(typed('price').replaceAll(',', ''));

    value.quantity = round(value.quantity, 3);
    value.unit_price = round(value.unit_price, 4);

    return { id: randomUUID(), line_no: line.lineNo, ...value, description: value.description || value.grade || `Line ${line.lineNo}` };
  });

/** Saves documents onto their order, then runs the check */
export const POST = async (request) => {
  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.submit', permission: 'reports.review' });

  const body = await request.json().catch(() => null);
  const poNumber = String(body?.poNumber ?? '').trim();
  const submitted = Array.isArray(body?.uploads) ? body.uploads : [];
  if (!PO_NUMBER.test(poNumber)) return bad('A valid PO number is required');
  if (!submitted.length || submitted.length > 3 || !submitted.every((upload) => UUID.test(upload?.id ?? ''))) return bad('Between one and three uploads are required');

  const sql = neon(process.env.DATABASE_URL);
  const corrections = Object.fromEntries(submitted.map((upload) => [upload.id, upload.corrections ?? {}]));
  const uploads = await sql`SELECT id, kind::text AS kind, file_name, reading, document_id FROM reports.uploads WHERE id = ANY(${submitted.map((upload) => upload.id)}::uuid[])`;
  if (uploads.length !== submitted.length) return bad('Upload not found', 404);
  if (new Set(uploads.map((upload) => upload.kind)).size !== uploads.length) return bad('Only one document of each kind can be saved at a time');

  for (const upload of uploads) {
    if (upload.document_id) return bad(`${upload.file_name} has already been saved`, 409);
    if (!upload.reading || upload.reading.error) return bad(`${upload.file_name} couldn't be read, so it can't be saved`);
    if (upload.reading.poNumber && upload.reading.poNumber !== poNumber) return bad(`${upload.file_name} is for PO ${upload.reading.poNumber}, not PO ${poNumber}`);

    const unchecked = upload.reading.fields.filter((field) => field.route !== 'accept' && !NUMBER.test(corrections[upload.id][field.id] ?? ''));
    if (unchecked.length) return bad(`Check ${unchecked.length} flagged ${unchecked.length === 1 ? 'value' : 'values'} in ${upload.file_name} first`);
  }

  const [order] = await sql`SELECT id, status::text AS status, supplier_name FROM reports.orders WHERE po_number = ${poNumber}`;
  if (order?.status === 'SENT_TO_ERP') return bad('This order has already been sent to the ERP', 409);

  const [current, revisions, previous] = order
    ? await Promise.all([
      sql`
        SELECT d.id, d.kind::text AS kind, d.currency, to_char(d.shipment_month, 'YYYY-MM-DD') AS shipment_month, d.variation_text, d.seller_name,
          COALESCE((SELECT json_agg(l) FROM reports.document_lines l WHERE l.document_id = d.id), '[]') AS lines
        FROM reports.documents d WHERE d.order_id = ${order.id} AND d.superseded_at IS NULL
      `,
      sql`SELECT kind::text AS kind, max(revision)::int AS revision FROM reports.documents WHERE order_id = ${order.id} GROUP BY kind`,
      sql`
        SELECT e.type::text AS type, e.severity::text AS severity, e.field, e.expected, e.actual, e.status::text AS status, e.resolution_note, e.resolved_by, e.resolved_at,
          COALESCE(to_jsonb(pl), to_jsonb(sl), to_jsonb(rl)) AS item
        FROM reports.exceptions e
        LEFT JOIN reports.document_lines pl ON pl.id = e.po_line_id
        LEFT JOIN reports.document_lines sl ON sl.id = e.sc_line_id
        LEFT JOIN reports.document_lines rl ON rl.id = e.reorder_line_id
        WHERE e.check_id = (SELECT id FROM reports.checks WHERE order_id = ${order.id} ORDER BY ran_at DESC LIMIT 1)
      `
    ])
    : [[], [], []];

  const orderId = order?.id ?? randomUUID();
  const documents = Object.fromEntries(current.map((document) => [document.kind, document]));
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
        lines: linesWithCorrections(reading, corrections[upload.id])
      };
      documents[upload.kind] = document;
      return { upload, document };
    });

  const seller = documents.SC?.seller_name;
  const [lastSc] = seller ? await sql`SELECT variation_text FROM reports.documents WHERE kind = 'SC' AND lower(seller_name) = lower(${seller}) ORDER BY uploaded_at DESC LIMIT 1` : [];
  const result = checkOrder(documents, { previousClause: lastSc?.variation_text ?? null });
  const checked = Boolean(documents.PO && documents.SC);
  const exceptions = carryOver(result.exceptions, previous).map((exception) => ({ id: randomUUID(), order_id: orderId, ...exception }));
  const open = exceptions.filter((exception) => exception.severity === 'BLOCKING' && exception.status === 'OPEN').length;
  const status = checked ? (open ? 'EXCEPTIONS' : 'CLEARED') : 'AWAITING_SC';
  const matchedPoLine = new Map(result.matches);
  const party = (kind) => saved.find(({ upload }) => upload.kind === kind)?.upload.reading.party;
  const supplier = order?.supplier_name ?? party('PO') ?? party('SC') ?? party('REORDER') ?? 'Unknown supplier';
  const checkId = randomUUID();
  const flow = startFlow(sql, 'reports.submit', { userId: user.id, parentFlowId: user.parent_flow_id, status: 'succeeded' });

  await sql.transaction([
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
    ...['REORDER', 'SC']
      .filter((kind) => documents[kind] && documents.PO && !saved.some(({ upload }) => upload.kind === kind))
      .flatMap((kind) => documents[kind].lines.map((line) => sql`UPDATE reports.document_lines SET matched_line_id = ${matchedPoLine.get(line.id) ?? null} WHERE id = ${line.id}`)),
    ...(checked
      ? [
        sql`
          INSERT INTO reports.checks (id, order_id, flow_id, reorder_document_id, po_document_id, sc_document_id, run_by, blocking_count, info_count)
          VALUES (${checkId}, ${orderId}, ${flow.id}, ${documents.REORDER?.id ?? null}, ${documents.PO.id}, ${documents.SC.id}, ${user.id}, ${result.blocking}, ${result.info})
        `,
        sql`
          INSERT INTO reports.exceptions (id, check_id, order_id, type, severity, field, reorder_line_id, po_line_id, sc_line_id, expected, actual, message, status, resolution_note, resolved_by, resolved_at)
          SELECT id, check_id, order_id, type, severity, field, reorder_line_id, po_line_id, sc_line_id, expected, actual, message, status, resolution_note, resolved_by, resolved_at
          FROM json_populate_recordset(null::reports.exceptions, ${JSON.stringify(exceptions.map((exception) => ({ ...exception, check_id: checkId })))}::json)
        `,
        logAudit(sql, { flowId: flow.id, action: 'CHECK_RUN', userId: user.id, resource: { table: 'reports.orders', id: orderId }, diff: { blocking: { to: result.blocking }, info: { to: result.info }, still_open: { to: open } } })
      ]
      : []),
    logAudit(sql, {
      flowId: flow.id,
      action: 'ORDER_DOCUMENTS_SAVED',
      userId: user.id,
      resource: { table: 'reports.orders', id: orderId },
      diff: { documents: { to: saved.map(({ upload }) => upload.kind).join(', ') }, status: { from: order?.status ?? null, to: status } }
    })
  ]);

  return Response.json({ poNumber, status, checked, blocking: result.blocking, open, info: result.info, accepted: exceptions.filter((exception) => exception.status === 'ACCEPTED').length, lines: documents.PO?.lines.length ?? 0 }, { status: 201 });
};
