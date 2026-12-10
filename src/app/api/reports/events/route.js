import { notifications, storage } from '@/app/admin/exception-reports/modules/aws';
import { collectReading } from '@/app/admin/exception-reports/modules/collect';
import { collectExpense } from '@/app/admin/expense-claims/modules/expense';
import { logAudit, startFlow } from '@/lib/audit';
import { readSnsMessage } from '@/lib/sns';
import { neon } from '@neondatabase/serverless';
import { createHash, timingSafeEqual } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_SESSION = /:assumed-role\/([^/]+)\/([^/]+)$/;
const ignored = () => new Response(null, { status: 204 });
const unauthorised = () => Response.json({ error: 'Unauthorised' }, { status: 401 });
const digest = (value) => createHash('sha256').update(value).digest();
const secretMatches = (given) => Boolean(process.env.REPORTS_EVENTS_SECRET && given) && timingSafeEqual(digest(given), digest(process.env.REPORTS_EVENTS_SECRET));

/** SNS notice for a finished Textract job, so reading completes with no browser open */
const textractJobDone = async (request) => {
  const message = await readSnsMessage(request, notifications.topicArn);
  if (!message) return unauthorised();
  if (message.Type !== 'Notification') return ignored();

  let job;
  try {
    job = JSON.parse(message.Message);
  } catch {
    return ignored();
  }
  if (!job?.JobId) return ignored();

  const sql = neon(process.env.DATABASE_URL);
  if (job.API === 'StartDocumentAnalysis') {
    const [upload] = await sql`SELECT id, kind, has_text, read_flow_id, textract_job_id, uploaded_by FROM reports.uploads WHERE textract_job_id = ${job.JobId} AND read_status = 'READING'`;
    if (upload) {
      const ok = await collectReading(sql, upload, upload.uploaded_by).then(() => true, () => false);
      if (!ok) return Response.json({ error: 'Temporary collection failure' }, { status: 502 });
    }
  }
  if (job.API === 'StartExpenseAnalysis') {
    const [receipt] = await sql`SELECT id, read_flow_id, textract_job_id, uploaded_by, to_char(file_date, 'YYYY-MM-DD') AS file_date FROM claims.receipts WHERE textract_job_id = ${job.JobId} AND read_status = 'READING'`;
    if (receipt) {
      const ok = await collectExpense(sql, receipt, receipt.uploaded_by).then(() => true, () => false);
      if (!ok) return Response.json({ error: 'Temporary collection failure' }, { status: 502 });
    }
  }

  return ignored();
};

/** EventBridge alert. Any use of the key without an audit flow is logged */
const keyUsed = async (request) => {
  if (!secretMatches(request.headers.get('x-reports-events-secret'))) return unauthorised();

  const detail = (await request.json().catch(() => null))?.detail;
  const objectArn = detail?.requestParameters?.encryptionContext?.['aws:s3:arn'] ?? '';
  const bucketArn = `arn:aws:s3:::${storage.bucket}/`;
  if (detail?.eventSource !== 'kms.amazonaws.com' || !storage.bucket || !objectArn.startsWith(bucketArn)) return ignored();

  const sql = neon(process.env.DATABASE_URL);
  const caller = detail.userIdentity?.arn ?? detail.userIdentity?.type ?? 'unknown';
  const [, role, session] = caller.match(ROLE_SESSION) ?? [];
  if (role && [process.env.REPORTS_ROLE_ARN, process.env.CLAIMS_ROLE_ARN].some((arn) => arn?.split('/').pop() === role) && UUID.test(session)) {
    const [flow] = await sql`SELECT 1 FROM observatory.flows WHERE id = ${session}`;
    if (flow) return ignored();
  }

  const eventId = String(detail.eventID ?? '');
  const [seen] = await sql`SELECT 1 FROM observatory.audit_logs WHERE action = 'KMS_KEY_USED_OUTSIDE_APP' AND diff -> 'event_id' ->> 'to' = ${eventId}`;
  if (seen) return ignored();

  const key = objectArn.slice(bucketArn.length);
  const segment = key.match(/^documents\/([^/]+)\//)?.[1];
  const uploadId = UUID.test(segment ?? '') ? segment : null;
  const receiptSegment = key.match(/^claims\/([^/]+)\//)?.[1];
  const receiptId = UUID.test(receiptSegment ?? '') ? receiptSegment : null;
  const flow = startFlow(sql, 'reports.aws-alert', { status: 'failed' });
  await sql.transaction([
    flow.query,
    logAudit(sql, {
      flowId: flow.id,
      action: 'KMS_KEY_USED_OUTSIDE_APP',
      outcome: 'failure',
      resource: uploadId ? { table: 'reports.uploads', id: uploadId } : receiptId ? { table: 'claims.receipts', id: receiptId } : null,
      diff: { caller: { to: caller }, event: { to: detail.eventName }, object: { to: key }, event_time: { to: detail.eventTime }, event_id: { to: eventId } }
    })
  ]);
  return Response.json({ alerted: true }, { status: 201 });
};

/** AWS webhook: SNS posts are checked by signature, EventBridge alerts by the shared secret */
export const POST = (request) => (request.headers.has('x-amz-sns-message-type') ? textractJobDone(request) : keyUsed(request));
