import { Badge } from '@/components/DataTable';
import { ActorName, ClickRow, FlowStatusBadge, formatDuration, timeFormat } from '@/components/Observatory';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { AppWindow, ArrowLeft, ScrollText } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'Session timeline' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_EVENTS = 2000;

/** Splits events into runs: session-level events stand alone, and consecutive events in one dialog flow share a group */
const groupByDialog = (events, flows) =>
  events.reduce((groups, event) => {
    const dialog = flows[event.flow_id]?.origin === 'client' ? flows[event.flow_id] : null;
    const last = groups.at(-1);
    if (dialog && last?.dialog?.id === dialog.id) last.events.push(event);
    else groups.push({ key: event.id, dialog, events: [event] });

    return groups;
  }, []);

const SessionTimeline = async ({ params }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'observatory.clickstream');

  const { sessionId } = await params;
  if (!UUID.test(sessionId)) notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [rows, [session]] = await Promise.all([
    sql`SELECT id, flow_id, user_id, timestamp, event_type, target_element, metadata FROM observatory.clickstream_events WHERE session_id = ${sessionId} ORDER BY seq LIMIT ${MAX_EVENTS + 1}`,
    sql`SELECT flow_id, expires_at > now() AS active FROM auth.sessions WHERE id = ${sessionId}`
  ]);
  if (!rows.length) notFound();

  const events = rows.slice(0, MAX_EVENTS);
  const flowIds = [...new Set(events.map((event) => event.flow_id).filter(Boolean))];
  const [flowRows, [owner]] = await Promise.all([sql`SELECT id, type, origin, status, parent_flow_id FROM observatory.flows WHERE id = ANY(${flowIds}::uuid[])`, sql`SELECT name FROM auth.users WHERE id = ${events[0].user_id}`]);
  const flows = Object.fromEntries(flowRows.map((flow) => [flow.id, flow]));
  const sessionFlowId = session?.flow_id ?? flowRows.find((flow) => flow.type === 'auth.session')?.id ?? flowRows.find((flow) => flow.origin === 'client')?.parent_flow_id;
  const first = events[0].timestamp;
  const last = events.at(-1).timestamp;

  return (
    <>
      <div className='mb-4 rounded-xl border border-neutral-200 bg-white p-4 sm:p-5'>
        <div className='flex flex-wrap items-center gap-2'>
          <h2 className='text-lg font-semibold text-neutral-900'>
            <ActorName name={owner?.name} id={events[0].user_id} />
          </h2>
          {session?.active ? <Badge tone='brand'>Active</Badge> : <Badge>Ended</Badge>}
          {sessionFlowId && hasPermission(user, 'observatory.audit_logs') && (
            <Link href={`/admin/audit-logs/flows/${sessionFlowId}`} className='ml-auto inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline'>
              <ScrollText className='size-4' />
              View with audit events
            </Link>
          )}
        </div>
        <dl className='mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4'>
          {[
            ['First event', timeFormat.format(first)],
            ['Last event', timeFormat.format(last)],
            ['Span', formatDuration(first, last)],
            [
              'Session ID',
              <code key='id' className='font-mono text-xs break-all'>
                {sessionId}
              </code>
            ]
          ].map(([label, value]) => (
            <div key={label} className='min-w-0'>
              <dt className='text-xs text-neutral-500'>{label}</dt>
              <dd className='text-neutral-900'>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {rows.length > MAX_EVENTS && <p className='mb-3 text-xs text-amber-800'>This session is long, so only its first {MAX_EVENTS} events are shown.</p>}
      <ol className='space-y-1 rounded-xl border border-neutral-200 bg-white p-4'>
        {groupByDialog(events, flows).map(({ key, dialog, events: grouped }) =>
          dialog
            ? (
              <li key={key} className='my-2 rounded-lg border border-neutral-200 bg-neutral-50/60'>
                <div className='flex flex-wrap items-center gap-2 border-b border-neutral-200 px-3 py-2 text-sm'>
                  <AppWindow className='size-4 shrink-0 text-neutral-400' />
                  <span className='font-mono text-xs font-medium text-neutral-800'>{dialog.type}</span>
                  <FlowStatusBadge status={dialog.status} />
                </div>
                <ol className='px-3 py-1'>
                  {grouped
                    .filter((event) => !['FLOW_START', 'FLOW_END'].includes(event.event_type))
                    .map((event) => (
                      <li key={event.id}>
                        <ClickRow click={event} />
                      </li>
                    ))}
                </ol>
              </li>
            )
            : (
              <li key={key}>
                <ClickRow click={grouped[0]} />
              </li>
            )
        )}
      </ol>
    </>
  );
};

const SessionPage = ({ params }) => {
  return (
    <>
      <header className='mb-6'>
        <Link href='/admin/clickstream' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Clickstream
        </Link>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Session timeline</h1>
      </header>
      <Suspense fallback={<div className='h-40 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <SessionTimeline params={params} />
      </Suspense>
    </>
  );
};

export default SessionPage;
