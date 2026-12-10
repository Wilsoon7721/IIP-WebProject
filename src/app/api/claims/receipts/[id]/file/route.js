import { receiptPrefix, storage, UUID, withAwsSession } from '@/app/admin/expense-claims/modules/aws';
import { endFlow, logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const LINK_SECONDS = 300;

export const GET = async (request, { params }) => {
  await connection();
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Receipt not found' }, { status: 404 });

  const resource = { table: 'claims.receipts', id };
  const user = await getUser();
  if (!hasPermission(user, 'claims.read')) return deny(user, { type: 'claims.view', permission: 'claims.read', resource });
  if (!storage.configured) return Response.json({ error: 'Receipt storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

  const sql = neon(process.env.DATABASE_URL);
  const [receipt] = await sql`SELECT storage_key, file_name, content_type FROM claims.receipts WHERE id = ${id}`;
  if (!receipt) return Response.json({ error: 'Receipt not found' }, { status: 404 });

  return withAwsSession(sql, user, { type: 'claims.view', prefix: receiptPrefix(id), resource }, async ({ flowId, s3 }) => {
    const fileName = receipt.file_name.replace(/[^\w.-]+/g, '_');
    const url = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: storage.bucket, Key: receipt.storage_key, ResponseContentType: receipt.content_type, ResponseContentDisposition: `inline; filename="${fileName}"` }),
      { expiresIn: LINK_SECONDS }
    );
    await sql.transaction([logAudit(sql, { flowId, action: 'RECEIPT_LINK_ISSUED', userId: user.id, resource, diff: { expires_in_seconds: { to: LINK_SECONDS } } }), endFlow(sql, flowId, 'succeeded')]);
    if (new URL(request.url).searchParams.get('format') === 'json') return Response.json({ url, contentType: receipt.content_type }, { headers: { 'Cache-Control': 'no-store' } });

    return new Response(null, { status: 303, headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }).catch(() => Response.json({ error: "The receipt couldn't be opened. Please try again." }, { status: 502 }));
};
