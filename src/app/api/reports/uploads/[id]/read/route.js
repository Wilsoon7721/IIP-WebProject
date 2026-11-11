import { documentPrefix, storage, withAwsSession } from '@/app/admin/exception-reports/modules/aws';
import { parseTextract } from '@/app/admin/exception-reports/modules/reading';
import { endFlow, logAudit } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { GetDocumentAnalysisCommand, StartDocumentAnalysisCommand } from '@aws-sdk/client-textract';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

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
        OutputConfig: { S3Bucket: storage.bucket, S3Prefix: `${documentPrefix(id)}textract` }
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

/** Checks a Textract job, closing a flow when completed */
export const GET = async (_request, { params }) => {
  await connection();
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.read', permission: 'reports.review', resource: { table: 'reports.uploads', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [upload] = await sql`SELECT kind, has_text, read_status, read_flow_id, textract_job_id, page_count, reading FROM reports.uploads WHERE id = ${id}`;
  if (!upload) return notFound();
  if (upload.read_status !== 'READING' || !upload.textract_job_id) return Response.json({ id, status: upload.read_status, pages: upload.page_count, reading: upload.reading });
  if (!storage.configured) return notConfigured();

  const resource = { table: 'reports.uploads', id };
  return withAwsSession(sql, user, { type: 'reports.read', prefix: documentPrefix(id), resource, flowId: upload.read_flow_id }, async ({ flowId, textract }) => {
    const job = await textract.send(new GetDocumentAnalysisCommand({ JobId: upload.textract_job_id, MaxResults: 1 }));
    if (job.JobStatus === 'IN_PROGRESS') return Response.json({ id, status: 'READING' });

    const read = job.JobStatus === 'SUCCEEDED';
    const pages = job.DocumentMetadata?.Pages ?? null;
    const blocks = [];
    let token;
    while (read) {
      const page = await textract.send(new GetDocumentAnalysisCommand({ JobId: upload.textract_job_id, MaxResults: 1000, NextToken: token }));
      blocks.push(...page.Blocks);
      token = page.NextToken;
      if (!token) break;
    }
    const aliases = read ? await sql`SELECT alias, grade FROM reports.item_aliases` : [];
    const reading = read ? parseTextract(blocks, { kind: upload.kind, hasText: Boolean(upload.has_text), aliases }) : null;
    const [claimed] = await sql`
      UPDATE reports.uploads SET read_status = ${read ? 'READ' : 'FAILED'}, page_count = ${pages}, read_at = now(), reading = ${reading && JSON.stringify(reading)}::jsonb
      WHERE id = ${id} AND read_status = 'READING' RETURNING id
    `;
    if (claimed)
      await sql.transaction([
        logAudit(sql, {
          flowId,
          action: read ? 'DOCUMENT_READ' : 'DOCUMENT_READ_FAILED',
          outcome: read ? 'success' : 'failure',
          userId: user.id,
          resource,
          diff: { pages: { to: pages }, lines: { to: reading?.lines.length ?? null }, ...(!read && { reason: { to: job.StatusMessage ?? job.JobStatus } }) }
        }),
        endFlow(sql, flowId, read ? 'succeeded' : 'failed')
      ]);

    return Response.json({ id, status: read ? 'READ' : 'FAILED', pages, reading });
  }).catch(async () => {
    await sql`UPDATE reports.uploads SET read_status = 'FAILED' WHERE id = ${id} AND read_status = 'READING'`;
    return Response.json({ id, status: 'FAILED', error: "The document couldn't be read. Please try again." }, { status: 502 });
  });
};
