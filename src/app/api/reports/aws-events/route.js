import { storage } from '@/app/admin/exception-reports/modules/aws';
import { logAudit, startFlow } from '@/lib/audit';
import { neon } from '@neondatabase/serverless';
import { createHash, timingSafeEqual } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_SESSION = /:assumed-role\/([^/]+)\/([^/]+)$/;
const ignored = () => new Response(null, { status: 204 });
const digest = (value) => createHash('sha256').update(value).digest();
const secretMatches = (given) => Boolean(process.env.REPORTS_EVENTS_SECRET && given) && timingSafeEqual(digest(given), digest(process.env.REPORTS_EVENTS_SECRET));

/** EventBridge webhook. Any use of the key without an audit flow is logged as an alert */
export const POST = async (request) => {
  if (!secretMatches(request.headers.get('x-reports-events-secret'))) return Response.json({ error: 'Unauthorised' }, { status: 401 });

  const detail = (await request.json().catch(() => null))?.detail;
  const objectArn = detail?.requestParameters?.encryptionContext?.['aws:s3:arn'] ?? '';
  const bucketArn = `arn:aws:s3:::${storage.bucket}/`;
  if (detail?.eventSource !== 'kms.amazonaws.com' || !storage.bucket || !objectArn.startsWith(bucketArn)) return ignored();

  const sql = neon(process.env.DATABASE_URL);
  const caller = detail.userIdentity?.arn ?? detail.userIdentity?.type ?? 'unknown';
  const [, role, session] = caller.match(ROLE_SESSION) ?? [];
  if (role && role === process.env.REPORTS_ROLE_ARN?.split('/').pop() && UUID.test(session)) {
    const [flow] = await sql`SELECT 1 FROM observatory.flows WHERE id = ${session}`;
    if (flow) return ignored();
  }

  const eventId = String(detail.eventID ?? '');
  const [seen] = await sql`SELECT 1 FROM observatory.audit_logs WHERE action = 'KMS_KEY_USED_OUTSIDE_APP' AND diff -> 'event_id' ->> 'to' = ${eventId}`;
  if (seen) return ignored();

  const key = objectArn.slice(bucketArn.length);
  const uploadId = key.match(/^documents\/([0-9a-f-]{36})\//)?.[1];
  const flow = startFlow(sql, 'reports.aws-alert', { status: 'failed' });
  await sql.transaction([
    flow.query,
    logAudit(sql, {
      flowId: flow.id,
      action: 'KMS_KEY_USED_OUTSIDE_APP',
      outcome: 'failure',
      resource: uploadId ? { table: 'reports.uploads', id: uploadId } : null,
      diff: { caller: { to: caller }, event: { to: detail.eventName }, object: { to: key }, event_time: { to: detail.eventTime }, event_id: { to: eventId } }
    })
  ]);
  return Response.json({ alerted: true }, { status: 201 });
};
