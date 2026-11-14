import { documentPrefix, notifications, storage, withAwsSession } from '@/app/admin/exception-reports/modules/aws';
import { collectReading, failReading } from '@/app/admin/exception-reports/modules/collect';
import { logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { StartDocumentAnalysisCommand } from '@aws-sdk/client-textract';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const OVERDUE = '3 minutes';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => Response.json({ error: 'Upload not found' }, { status: 404 });
const notConfigured = () => Response.json({ error: 'Document storage is not set up here.', code: 'STORAGE_NOT_CONFIGURED' }, { status: 503 });

/** Starts a Textract job */
export const POST = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.read', permission: 'reports.review', resource: { table: 'reports.uploads', id } });
  if (!storage.configured) return notConfigured();

  const sql = neon(process.env.DATABASE_URL);
  const [upload] = await sql`UPDATE reports.uploads SET read_status = 'READING' WHERE id = ${id} AND read_status IN ('PENDING', 'FAILED') RETURNING storage_key`;
  if (!upload) {
    const [existing] = await sql`SELECT read_status FROM reports.uploads WHERE id = ${id}`;
    return existing ? Response.json({ error: `This upload can't be read now (${existing.read_status.toLowerCase()})` }, { status: 409 }) : notFound();
  }

  const resource = { table: 'reports.uploads', id };
  return withAwsSession(sql, user, { type: 'reports.read', prefix: documentPrefix(id), resource }, async ({ flowId, textract }) => {
    const { JobId } = await textract.send(
      new StartDocumentAnalysisCommand({
        DocumentLocation: { S3Object: { Bucket: storage.bucket, Name: upload.storage_key } },
        FeatureTypes: ['TABLES'],
        ClientRequestToken: flowId,
        JobTag: flowId,
        OutputConfig: { S3Bucket: storage.bucket, S3Prefix: `${documentPrefix(id)}textract` },
        ...(notifications.configured && { NotificationChannel: notifications.channel })
      })
    );
    await sql.transaction([
      sql`UPDATE reports.uploads SET textract_job_id = ${JobId}, read_flow_id = ${flowId} WHERE id = ${id}`,
      logAudit(sql, { flowId, action: 'DOCUMENT_READ_STARTED', userId: user.id, resource })
    ]);
    return Response.json({ id, status: 'READING' }, { status: 202 });
  }).catch(async () => {
    await sql`UPDATE reports.uploads SET read_status = 'FAILED' WHERE id = ${id}`;
    return Response.json({ error: "The document couldn't be sent for reading. Please try again." }, { status: 502 });
  });
};

/** A job's state. With SNS set up, AWS is only asked once a notification looks overdue */
export const GET = async (_request, { params }) => {
  await connection();
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.read', permission: 'reports.review', resource: { table: 'reports.uploads', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [upload] = await sql`
    SELECT u.id, u.kind, u.has_text, u.read_status, u.read_flow_id, u.textract_job_id, u.page_count, u.reading, f.started_at > now() - ${OVERDUE} AS recent
    FROM reports.uploads u LEFT JOIN observatory.flows f ON f.id = u.read_flow_id WHERE u.id = ${id}
  `;
  if (!upload) return notFound();
  if (upload.read_status !== 'READING' || !upload.textract_job_id) return Response.json({ id, status: upload.read_status, pages: upload.page_count, reading: upload.reading });
  if (notifications.configured && upload.recent) return Response.json({ id, status: 'READING' });
  if (!storage.configured) return notConfigured();

  return collectReading(sql, upload, user.id)
    .then((result) => Response.json(result))
    .catch(async () => {
      await failReading(sql, id);
      return Response.json({ id, status: 'FAILED', error: "The document couldn't be read. Please try again." }, { status: 502 });
    });
};
