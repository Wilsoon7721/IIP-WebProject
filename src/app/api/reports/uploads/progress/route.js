import { notifications, storage } from '@/app/admin/exception-reports/modules/aws';
import { collectReading, failReading } from '@/app/admin/exception-reports/modules/collect';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Progress of a batch of uploads for the background task bar */
export const GET = async (request) => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return deny(user, { type: 'reports.read', permission: 'reports.review' });

  const ids = (new URL(request.url).searchParams.get('ids') ?? '').split(',').filter((id) => UUID.test(id)).slice(0, 10);
  if (!ids.length) return Response.json({ error: 'No uploads given' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const uploads = await sql`
    SELECT u.id, u.kind, u.has_text, u.read_status::text AS status, u.read_flow_id, u.textract_job_id, u.reading, NOT coalesce(f.started_at > now() - interval '3 minutes', false) AS overdue
    FROM reports.uploads u LEFT JOIN observatory.flows f ON f.id = u.read_flow_id WHERE u.id = ANY(${ids}::uuid[])
  `;
  const settled = await Promise.all(
    uploads.map(async (upload) => {
      if (upload.status !== 'READING' || !upload.textract_job_id || !storage.configured || (notifications.configured && !upload.overdue)) return upload;

      const result = await collectReading(sql, upload, user.id).catch(() => failReading(sql, upload.id).then(() => ({ status: 'FAILED' })));
      return { ...upload, status: result.status, reading: result.reading ?? upload.reading };
    })
  );

  const reading = settled.filter((upload) => ['PENDING', 'READING'].includes(upload.status)).length;
  const failed = settled.filter((upload) => upload.status === 'FAILED').length;
  const toCheck = settled.reduce((count, upload) => count + (upload.reading?.fields ?? []).filter((field) => field.route !== 'accept').length, 0);
  if (reading) return Response.json({ status: 'running', done: settled.length - reading, total: settled.length });

  return Response.json({
    status: failed ? 'failed' : 'done',
    done: settled.length,
    total: settled.length,
    detail: [failed && `${failed} couldn't be read`, toCheck && `${plural(toCheck, 'value')} to check by hand`].filter(Boolean).join(', ') || 'Ready to save and check'
  });
};
