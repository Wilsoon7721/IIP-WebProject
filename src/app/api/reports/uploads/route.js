import { documentPrefix, storage, withAwsSession } from '@/app/admin/exception-reports/modules/aws';
import { readLocally } from '@/app/admin/exception-reports/modules/reading';
import { endFlow, logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

const KINDS = ['REORDER', 'PO', 'SC'];
const MAX_BYTES = 8 * 1024 * 1024;
const startsWith = (hex) => (body) => body.subarray(0, hex.length / 2).toString('hex') === hex;
const isText = (body) => !body.subarray(0, 4096).includes(0);
const OLE = startsWith('d0cf11e0a1b11ae1');

/** Each accepted extension's stored type + a check of the file's starting bytes */
const TYPES = {
  pdf: { mime: 'application/pdf', looksRight: startsWith('255044462d'), readable: true },
  png: { mime: 'image/png', looksRight: startsWith('89504e470d0a1a0a'), readable: true },
  jpg: { mime: 'image/jpeg', looksRight: startsWith('ffd8ff'), readable: true },
  jpeg: { mime: 'image/jpeg', looksRight: startsWith('ffd8ff'), readable: true },
  tif: { mime: 'image/tiff', looksRight: (body) => startsWith('49492a00')(body) || startsWith('4d4d002a')(body), readable: true },
  tiff: { mime: 'image/tiff', looksRight: (body) => startsWith('49492a00')(body) || startsWith('4d4d002a')(body), readable: true },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', looksRight: startsWith('504b0304'), readable: false },
  xls: { mime: 'application/vnd.ms-excel', looksRight: OLE, readable: false },
  msg: { mime: 'application/vnd.ms-outlook', looksRight: OLE, readable: false },
  csv: { mime: 'text/csv', looksRight: isText, readable: false },
  eml: { mime: 'message/rfc822', looksRight: isText, readable: false }
};

/** Stores a doc in S3 named after its upload flow */
export const POST = async (request) => {
  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.upload', permission: 'reports.review' });
  if (!storage.configured) return Response.json({ error: 'Document storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

  const form = await request.formData().catch(() => null);
  const kind = form?.get('kind');
  const file = form?.get('file');
  if (!KINDS.includes(kind) || !(file instanceof File)) return Response.json({ error: 'A document kind and a file are required' }, { status: 400 });

  const extension = file.name.split('.').pop().toLowerCase();
  const type = TYPES[extension];
  if (!type) return Response.json({ error: `.${extension} files can't be read.` }, { status: 400 });
  if (file.size === 0) return Response.json({ error: 'This file is empty.' }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: 'The limit is 8 MB.' }, { status: 413 });

  const body = Buffer.from(await file.arrayBuffer());
  if (!type.looksRight(body)) return Response.json({ error: `This file isn't a valid .${extension} file. Check that it opens, then upload it again.` }, { status: 400 });

  const id = randomUUID();
  const key = `${documentPrefix(id)}original.${extension}`;
  const fileName = file.name.slice(0, 255);
  const resource = { table: 'reports.uploads', id };
  const sql = neon(process.env.DATABASE_URL);
  const aliases = await sql`SELECT alias, grade FROM reports.item_aliases`;
  const reading = readLocally(extension, body, { kind, aliases });
  const hasText = extension === 'pdf' ? body.includes('/Font') : type.readable ? false : null;
  return withAwsSession(sql, user, { type: 'reports.upload', prefix: documentPrefix(id), resource }, async ({ flowId, s3 }) => {
    await s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: body, ContentType: type.mime }));
    const readStatus = type.readable ? 'PENDING' : 'NOT_NEEDED';
    await sql.transaction([
      sql`
        INSERT INTO reports.uploads (id, kind, file_name, content_type, size_bytes, storage_key, uploaded_by, upload_flow_id, read_status, has_text, reading)
        VALUES (${id}, ${kind}, ${fileName}, ${type.mime}, ${file.size}, ${key}, ${user.id}, ${flowId}, ${readStatus}, ${hasText}, ${reading && JSON.stringify(reading)}::jsonb)
      `,
      logAudit(sql, { flowId, action: 'DOCUMENT_UPLOADED', userId: user.id, resource, diff: { kind: { to: kind }, file_name: { to: fileName }, size_bytes: { to: file.size } } }),
      endFlow(sql, flowId, 'succeeded')
    ]);
    return Response.json({ id, readStatus, reading }, { status: 201 });
  }).catch(() => Response.json({ error: "The file couldn't be stored. Please try again." }, { status: 502 }));
};
