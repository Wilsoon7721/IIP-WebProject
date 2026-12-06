import { documentPrefix, storage, withAwsSession } from '@/app/admin/exception-reports/modules/aws';
import { endFlow, logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK_SECONDS = 300;

/** Redirects to a 5-minute S3 link, or returns it with ?format=json */
export const GET = async (request, { params }) => {
  await connection();
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Upload not found' }, { status: 404 });

  const user = await getUser();
  if (!hasPermission(user, 'reports.read') && !hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.view', permission: 'reports.read', resource: { table: 'reports.uploads', id } });
  if (!storage.configured) return Response.json({ error: 'Document storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

  const sql = neon(process.env.DATABASE_URL);
  const [upload] = await sql`SELECT storage_key, file_name, content_type FROM reports.uploads WHERE id = ${id}`;
  if (!upload) return Response.json({ error: 'Upload not found' }, { status: 404 });

  const resource = { table: 'reports.uploads', id };
  return withAwsSession(sql, user, { type: 'reports.view', prefix: documentPrefix(id), resource }, async ({ flowId, s3 }) => {
    const fileName = upload.file_name.replace(/[^\w.-]+/g, '_');
    const url = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: storage.bucket, Key: upload.storage_key, ResponseContentType: upload.content_type, ResponseContentDisposition: `inline; filename="${fileName}"` }),
      { expiresIn: LINK_SECONDS }
    );
    await sql.transaction([logAudit(sql, { flowId, action: 'DOCUMENT_LINK_ISSUED', userId: user.id, resource, diff: { expires_in_seconds: { to: LINK_SECONDS } } }), endFlow(sql, flowId, 'succeeded')]);
    if (new URL(request.url).searchParams.get('format') === 'json') return Response.json({ url, contentType: upload.content_type }, { headers: { 'Cache-Control': 'no-store' } });

    return new Response(null, { status: 303, headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }).catch(() => Response.json({ error: "The file couldn't be opened. Please try again." }, { status: 502 }));
};
