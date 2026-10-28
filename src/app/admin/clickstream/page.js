import DataTable, { Badge, DataTableSkeleton } from '@/components/DataTable';
import FilterBar from '@/components/FilterBar';
import { ActorName, formatDuration } from '@/components/Observatory';
import Pagination from '@/components/Pagination';
import { blindIndex } from '@/lib/crypto';
import { getUser, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'Clickstream' };

const PAGE_SIZE = 25;
const DEFAULTS = { q: '', status: '', range: 'all', sort: 'newest' };
const RANGES = { '24h': 1, '7d': 7, '30d': 30 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const dateFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeZone: 'Asia/Singapore' });
const clockFormat = new Intl.DateTimeFormat('en-SG', { timeStyle: 'short', timeZone: 'Asia/Singapore' });

const columns = [
  { label: 'User', render: (session) => <ActorName name={session.user_name} id={session.user_id} /> },
  {
    label: 'Activity',
    className: 'whitespace-nowrap',
    render: (session) => (
      <span className='block'>
        <span className='block text-neutral-900'>{dateFormat.format(session.last_at)}</span>
        <span className='block text-xs text-neutral-500 tabular-nums'>
          {clockFormat.format(session.first_at)} - {clockFormat.format(session.last_at)} ({formatDuration(session.first_at, session.last_at)})
        </span>
      </span>
    )
  },
  {
    label: 'Recorded',
    render: (session) => (
      <span className='block'>
        <span className='block text-neutral-900'>{session.events} events</span>
        <span className='block text-xs text-neutral-500'>
          {session.page_views} page views, {session.dialogs} dialogs
        </span>
      </span>
    )
  },
  { label: 'Session', render: (session) => (session.active ? <Badge tone='brand'>Active</Badge> : <Badge>Ended</Badge>) },
  {
    label: 'Timeline',
    className: 'sm:text-right',
    render: (session) => (
      <Link href={`/admin/clickstream/${session.session_id}`} data-track='clickstream.open-session' className='inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-700 hover:underline'>
        Open
        <ChevronRight className='size-3.5' />
      </Link>
    )
  }
];

/** Reads the filters from the query string. Anything not allowed falls back to its default */
const readFilters = (params) => {
  const pick = (key, allowed) => (typeof params[key] === 'string' && (!allowed || allowed.includes(params[key])) ? params[key] : DEFAULTS[key]);
  return {
    q: pick('q').trim().slice(0, 200),
    status: pick('status', ['active', 'ended']),
    range: pick('range', ['all', ...Object.keys(RANGES)]),
    sort: pick('sort', ['newest', 'oldest'])
  };
};

const SessionList = async ({ searchParams }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'observatory.clickstream');

  const params = await searchParams;
  const filters = readFilters(params);
  const page = Math.max(0, Number.parseInt(params.page, 10) - 1 || 0);
  const like = `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`;
  const emailIndex = EMAIL.test(filters.q) ? blindIndex(filters.q.toLowerCase(), 'auth.users.email') : null;
  const since = RANGES[filters.range] ? new Date(Date.now() - RANGES[filters.range] * 86_400_000).toISOString() : null;

  const sql = neon(process.env.DATABASE_URL);
  const sessions = await sql`
    WITH sessions AS (
      SELECT c.session_id, c.user_id, min(c.timestamp) AS first_at, max(c.timestamp) AS last_at, count(*)::int AS events,
        count(*) FILTER (WHERE c.event_type = 'PAGE_VIEW')::int AS page_views, count(DISTINCT c.flow_id) FILTER (WHERE f.origin = 'client')::int AS dialogs
      FROM observatory.clickstream_events c LEFT JOIN observatory.flows f ON f.id = c.flow_id
      GROUP BY c.session_id, c.user_id
    )
    SELECT s.*, u.name AS user_name, state.active, count(*) OVER ()::int AS total
    FROM sessions s LEFT JOIN auth.users u ON u.id = s.user_id
    LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM auth.sessions a WHERE a.id::text = s.session_id AND a.expires_at > now()) AS active) state ON true
    WHERE (${filters.q} = '' OR u.name ILIKE ${like} OR s.session_id = ${filters.q} OR s.user_id::text = ${filters.q} OR (${emailIndex}::text IS NOT NULL AND u.email_blind_index = ${emailIndex}))
      AND (${since}::timestamptz IS NULL OR s.last_at >= ${since}::timestamptz)
      AND (${filters.status} = '' OR state.active = (${filters.status} = 'active'))
    ORDER BY CASE WHEN ${filters.sort === 'oldest'} THEN s.last_at END ASC, s.last_at DESC
    LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
  `;

  const href = (target) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([key, value]) => value && value !== DEFAULTS[key]));
    if (target > 0) query.set('page', String(target + 1));

    return query.size ? `/admin/clickstream?${query}` : '/admin/clickstream';
  };

  return (
    <>
      <FilterBar
        path='/admin/clickstream'
        filters={filters}
        defaults={DEFAULTS}
        placeholder='Search by user name, exact email, user ID or session ID'
        selects={[
          {
            key: 'status',
            label: 'Session',
            options: [
              ['', 'Any session'],
              ['active', 'Active'],
              ['ended', 'Ended']
            ]
          },
          {
            key: 'range',
            label: 'Last active',
            options: [
              ['all', 'All time'],
              ['24h', 'Last 24 hours'],
              ['7d', 'Last 7 days'],
              ['30d', 'Last 30 days']
            ]
          },
          {
            key: 'sort',
            label: 'Sort',
            options: [
              ['newest', 'Most recent first'],
              ['oldest', 'Oldest first']
            ]
          }
        ]} />
      <DataTable columns={columns} rows={sessions} rowKey={(session) => session.session_id} empty={filters.q || since || filters.status ? 'No sessions match these filters.' : 'No page views or clicks have been recorded yet.'} />
      <Pagination page={page} pageSize={PAGE_SIZE} shown={sessions.length} total={sessions[0]?.total ?? 0} noun='sessions' href={href} />
    </>
  );
};

const ClickstreamPage = ({ searchParams }) => {
  return (
    <>
      <header className='mb-6'>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Clickstream</h1>
      </header>
      <Suspense fallback={<DataTableSkeleton rows={8} />}>
        <SessionList searchParams={searchParams} />
      </Suspense>
    </>
  );
};

export default ClickstreamPage;
