import { readUpload, RECEIPT_TYPES, receiptPrefix, storage, UUID, withAwsSession } from '@/app/admin/expense-claims/modules/aws';
import { parseFileName } from '@/app/admin/expense-claims/modules/files';
import { extractReceipt } from '@/app/admin/expense-claims/modules/receipt';
import { endFlow, logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { neon } from '@neondatabase/serverless';
import { createHash, randomUUID } from 'node:crypto';

const isUnit = (value) => typeof value === 'number' && value >= -0.1 && value <= 1.1;

/** Text lines read in the browser, kept only when they have the expected shape */
const cleanLines = (value) => {
  if (!Array.isArray(value) || value.length > 600) return null;

  const lines = value.filter((line) => line && typeof line.text === 'string').map((line) => ({
    text: line.text.slice(0, 300),
    confidence: Math.max(0, Math.min(100, Number(line.confidence) || 0)),
    page: Math.max(1, Math.min(20, Number.parseInt(line.page, 10) || 1)),
    polygon: Array.isArray(line.polygon) && line.polygon.length === 4 && line.polygon.every((point) => isUnit(point?.X) && isUnit(point?.Y)) ? line.polygon.map(({ X, Y }) => ({ X, Y })) : null
  }));
  return lines.length ? lines : null;
};

const ROUTES = ['pdf_text'];

/** Stores one receipt; PDF text read in the browser is re-extracted here, so only the text comes from the client */
export const POST = async (request, { params }) => {
  const { id: runId } = await params;
  if (!UUID.test(runId)) return Response.json({ error: 'Run not found' }, { status: 404 });

  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.receipt', permission: 'claims.review', resource: { table: 'claims.runs', id: runId } });
  if (!storage.configured) return Response.json({ error: 'Receipt storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

  const form = await request.formData().catch(() => null);
  const upload = await readUpload(form?.get('file'), RECEIPT_TYPES);
  if (upload.error) return upload.error;

  const sql = neon(process.env.DATABASE_URL);
  const [run] = await sql`SELECT status FROM claims.runs WHERE id = ${runId}`;
  if (!run) return Response.json({ error: 'Run not found' }, { status: 404 });
  if (run.status === 'CLOSED') return Response.json({ error: 'This run is closed' }, { status: 409 });

  let lines = null;
  try {
    lines = cleanLines(JSON.parse(form.get('lines') ?? 'null'));
  } catch {
    lines = null;
  }
  const route = ROUTES.includes(form.get('route')) ? form.get('route') : null;
  const pages = Math.max(1, Math.min(20, Number.parseInt(form.get('pages'), 10) || 1));
  const name = parseFileName(upload.fileName);
  const reading = lines && route ? extractReceipt(lines, { source: route, pages, fileDate: name?.date }) : null;

  const id = randomUUID();
  const key = `${receiptPrefix(id)}original.${upload.extension}`;
  const hash = createHash('sha256').update(upload.body).digest('hex');
  const resource = { table: 'claims.receipts', id };
  return withAwsSession(sql, user, { type: 'claims.receipt', prefix: receiptPrefix(id), resource }, async ({ flowId, s3 }) => {
    // The row is saved before the file, so a closed run refuses the receipt before anything reaches S3
    await sql.transaction([
      sql`SELECT 1 FROM claims.runs WHERE id = ${runId} FOR UPDATE`,
      sql`SELECT (CASE WHEN status = 'CLOSED' THEN 'run closed' ELSE '0' END)::int FROM claims.runs WHERE id = ${runId}`,
      sql`
        INSERT INTO claims.receipts (id, run_id, file_name, content_type, size_bytes, storage_key, content_hash, claim_ref, staff_id, file_date, item_name, read_route, read_status, reading, page_count, uploaded_by, upload_flow_id, read_at)
        VALUES (${id}, ${runId}, ${upload.fileName}, ${upload.type.mime}, ${upload.body.length}, ${key}, ${hash}, ${name?.claimRef ?? null}, ${name?.staffId ?? null}, ${name?.date ?? null}, ${name?.item.slice(0, 255) ?? null},
          ${reading ? route : null}, ${reading ? 'READ' : 'PENDING'}, ${reading && JSON.stringify(reading)}::jsonb, ${reading ? pages : null}, ${user.id}, ${flowId}, CASE WHEN ${Boolean(reading)} THEN now() END)
      `,
      sql`UPDATE claims.runs SET receipt_count = receipt_count + 1, status = CASE WHEN status = 'CLEARED' THEN 'NEEDS_REVIEW'::claims.run_status ELSE status END WHERE id = ${runId}`
    ]);
    try {
      await s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: upload.body, ContentType: upload.type.mime }));
    } catch (error) {
      await sql.transaction([
        sql`SELECT 1 FROM claims.runs WHERE id = ${runId} FOR UPDATE`,
        sql`DELETE FROM claims.receipts WHERE id = ${id}`,
        sql`UPDATE claims.runs SET receipt_count = receipt_count - 1 WHERE id = ${runId}`
      ]);
      throw error;
    }
    await sql.transaction([
      logAudit(sql, { flowId, action: 'RECEIPT_UPLOADED', userId: user.id, resource, diff: { file_name: { to: upload.fileName }, read_route: { to: reading ? route : null }, size_bytes: { to: upload.body.length } } }),
      endFlow(sql, flowId, 'succeeded')
    ]);
    return Response.json({ id, readStatus: reading ? 'READ' : 'PENDING', reading }, { status: 201 });
  }).catch((error) =>
    String(error?.message).includes('run closed')
      ? Response.json({ error: 'This run is closed' }, { status: 409 })
      : Response.json({ error: "The receipt couldn't be stored. Please try again." }, { status: 502 })
  );
};

/** The run and its receipts so far, for picking the form back up after a reload */
export const GET = async (_request, { params }) => {
  const { id: runId } = await params;
  if (!UUID.test(runId)) return Response.json({ error: 'Run not found' }, { status: 404 });

  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.read', permission: 'claims.review', resource: { table: 'claims.runs', id: runId } });

  const sql = neon(process.env.DATABASE_URL);
  const [[run], items, receipts] = await Promise.all([
    sql`SELECT id, number, status::text AS status FROM claims.runs WHERE id = ${runId}`,
    sql`
      SELECT id, row_number, staff_id, staff_name, claim_name, claim_code, claim_ref, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, amount::float, gst_amount::float, attachment_name
      FROM claims.claim_items WHERE run_id = ${runId} ORDER BY row_number
    `,
    sql`SELECT id, file_name, size_bytes, read_status::text AS status, read_route::text AS route, reading FROM claims.receipts WHERE run_id = ${runId} ORDER BY file_name`
  ]);
  if (!run) return Response.json({ error: 'Run not found' }, { status: 404 });

  return Response.json({ ...run, items, receipts });
};
