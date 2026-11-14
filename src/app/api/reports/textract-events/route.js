import { notifications } from '@/app/admin/exception-reports/modules/aws';
import { collectReading, failReading } from '@/app/admin/exception-reports/modules/collect';
import { readSnsMessage } from '@/lib/sns';
import { neon } from '@neondatabase/serverless';

const done = () => new Response(null, { status: 204 });

/** SNS webhook for finished Textract jobs, so reading completes with no browser open */
export const POST = async (request) => {
  const message = await readSnsMessage(request, notifications.topicArn);
  if (!message) return Response.json({ error: 'Unauthorised' }, { status: 401 });
  if (message.Type !== 'Notification') return done();

  let job;
  try {
    job = JSON.parse(message.Message);
  } catch {
    return done();
  }
  if (job?.API !== 'StartDocumentAnalysis' || !job.JobId) return done();

  const sql = neon(process.env.DATABASE_URL);
  const [upload] = await sql`SELECT id, kind, has_text, read_flow_id, textract_job_id, uploaded_by FROM reports.uploads WHERE textract_job_id = ${job.JobId} AND read_status = 'READING'`;
  if (!upload) return done();

  await collectReading(sql, upload, upload.uploaded_by).catch(() => failReading(sql, upload.id));
  return done();
};
