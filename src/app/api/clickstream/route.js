import { findSession, SESSION_COOKIE } from '@/lib/auth';
import { neon } from '@neondatabase/serverless';
import { cookies } from 'next/headers';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_TYPE = /^[A-Z][A-Z_]{1,49}$/;
const FLOW_TYPE = /^[a-z][a-z0-9_.-]{0,99}$/;
const FLOW_STATUS = ['succeeded', 'failed', 'abandoned'];

/** Cleans 1 client event or returns null to drop it */
const clean = (event, index) => {
  if (!EVENT_TYPE.test(event?.type ?? '')) return null;

  const metadata = event.metadata && typeof event.metadata === 'object' && !Array.isArray(event.metadata) && JSON.stringify(event.metadata).length <= 2000 ? event.metadata : null;
  if (event.type === 'FLOW_START' && !FLOW_TYPE.test(metadata?.flow_type ?? '')) return null;
  if (event.type === 'FLOW_END' && !FLOW_STATUS.includes(metadata?.status)) return null;

  const at = Date.parse(event.at);
  return {
    index,
    type: event.type,
    target: typeof event.target === 'string' ? event.target.slice(0, 100) : null,
    flow_id: UUID.test(event.flowId ?? '') ? event.flowId : null,
    at: new Date(at > Date.now() - 86_400_000 && at <= Date.now() + 60_000 ? at : Date.now()).toISOString(),
    metadata
  };
};

/** Takes a batch of up to 100 events for the signed-in session. Client flows open and close from FLOW_START and FLOW_END */
export const POST = async (request) => {
  const session = await findSession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return Response.json({ error: 'Please sign in to continue.' }, { status: 401 });
  if (Number(request.headers.get('content-length')) > 65_536) return Response.json({ error: 'Batch is too large' }, { status: 413 });

  const body = await request.json().catch(() => null);
  const events = (Array.isArray(body?.events) ? body.events.slice(0, 100) : []).map(clean).filter(Boolean);
  if (!events.length) return Response.json({ error: 'No valid events' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const batch = JSON.stringify(events);
  await sql.transaction([
    sql`INSERT INTO observatory.flows AS f (id, type, origin, user_id, parent_flow_id, started_at) SELECT e.flow_id, e.metadata->>'flow_type', 'client', ${session.user_id}, ${session.flow_id}, e.at FROM jsonb_to_recordset(${batch}::jsonb) AS e(index int, type text, target text, flow_id uuid, at timestamptz, metadata jsonb) WHERE e.type = 'FLOW_START' AND e.flow_id IS NOT NULL ON CONFLICT (id) DO UPDATE SET type = EXCLUDED.type, started_at = LEAST(f.started_at, EXCLUDED.started_at) WHERE f.user_id = EXCLUDED.user_id AND f.origin = 'client' AND f.type = 'client'`,
    sql`INSERT INTO observatory.clickstream_events (flow_id, timestamp, session_id, user_id, event_type, target_element, metadata) SELECT COALESCE(f.id, ${session.flow_id}), e.at, ${session.id}, ${session.user_id}, e.type, e.target, e.metadata FROM jsonb_to_recordset(${batch}::jsonb) AS e(index int, type text, target text, flow_id uuid, at timestamptz, metadata jsonb) LEFT JOIN observatory.flows f ON f.id = e.flow_id AND f.user_id = ${session.user_id} AND f.origin = 'client' ORDER BY e.index`,
    sql`UPDATE observatory.flows f SET status = e.metadata->>'status', ended_at = e.at FROM jsonb_to_recordset(${batch}::jsonb) AS e(index int, type text, target text, flow_id uuid, at timestamptz, metadata jsonb) WHERE e.type = 'FLOW_END' AND f.id = e.flow_id AND f.user_id = ${session.user_id} AND f.origin = 'client' AND f.status = 'open'`
  ]);
  return new Response(null, { status: 204 });
};
