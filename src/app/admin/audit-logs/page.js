import DataTable, { DataTableSkeleton } from '@/components/DataTable';
import FilterBar from '@/components/FilterBar';
import { actionLabel, ActorName, OutcomeBadge } from '@/components/Observatory';
import Pagination from '@/components/Pagination';
import { blindIndex } from '@/lib/crypto';
import { getUser, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'Audit Logs' };

const PAGE_SIZE = 50;
const DEFAULTS = { q: '', outcome: '', category: '', range: 'all', sort: 'newest' };
const RANGES = { '24h': 1, '7d': 7, '30d': 30 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const dateFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeZone: 'Asia/Singapore' });
const clockFormat = new Intl.DateTimeFormat('en-SG', { timeStyle: 'medium', timeZone: 'Asia/Singapore' });

const columns = [
  {
    label: 'Time',
    className: 'whitespace-nowrap',
    render: (event) => (
      <span className='block'>
        <span className='block text-neutral-900'>{dateFormat.format(event.timestamp)}</span>
        <span className='block text-xs text-neutral-500 tabular-nums'>{clockFormat.format(event.timestamp)}</span>
      </span>
    )
  },
  {
    label: 'Event',
    render: (event) => (
      <span className='block'>
        <span className='flex flex-wrap items-center justify-end gap-2 sm:justify-start'>
          <span className='font-medium text-neutral-900'>{actionLabel(event.action)}</span>
          <OutcomeBadge outcome={event.outcome} />
        </span>
        <code className='block font-mono text-xs text-neutral-500'>{event.action}</code>
      </span>
    )
  },
  { label: 'Actor', render: (event) => <ActorName name={event.actor_name} id={event.user_id} /> },
  {
    label: 'Resource',
    render: (event) =>
      event.resource_table
        ? (
          <span className='block'>
            <span className='block text-neutral-900'>{event.resource_name ?? <span className='text-neutral-400'>Deleted</span>}</span>
            <span className='block text-xs text-neutral-500'>{event.resource_table.replace('auth.', '')}</span>
          </span>
        )
        : <span className='text-neutral-400'>—</span>
  },
  {
    label: 'Flow',
    className: 'sm:text-right',
    render: (event) =>
      event.flow_id && (
        <Link href={`/admin/audit-logs/flows/${event.flow_id}`} data-track='audit-logs.open-flow' className='inline-flex cursor-pointer items-center gap-1 font-mono text-xs font-medium text-brand-700 hover:underline'>
          {event.flow_type}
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
    outcome: pick('outcome', ['success', 'failure', 'denied']),
    category: /^[a-z][a-z0-9_-]{0,49}$/.test(params.category ?? '') ? params.category : '',
    range: pick('range', ['all', ...Object.keys(RANGES)]),
    sort: pick('sort', ['newest', 'oldest'])
  };
};

const AuditLogList = async ({ searchParams }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'observatory.audit_logs');

  const params = await searchParams;
  const filters = readFilters(params);
  const page = Math.max(0, Number.parseInt(params.page, 10) - 1 || 0);
  const like = `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`;
  const emailIndex = EMAIL.test(filters.q) ? blindIndex(filters.q.toLowerCase(), 'auth.users.email') : null;
  const since = RANGES[filters.range] ? new Date(Date.now() - RANGES[filters.range] * 86_400_000).toISOString() : null;
  const oldest = filters.sort === 'oldest';

  const sql = neon(process.env.DATABASE_URL);
  const [events, categories] = await Promise.all([
    sql`
      SELECT a.id, a.timestamp, a.action, a.outcome, a.user_id, a.resource_table, a.resource_id, a.flow_id, f.type AS flow_type, actor.name AS actor_name, resource.name AS resource_name, count(*) OVER ()::int AS total FROM observatory.audit_logs a
      LEFT JOIN observatory.flows f ON f.id = a.flow_id LEFT JOIN auth.users actor ON actor.id = a.user_id LEFT JOIN LATERAL (
        SELECT CASE a.resource_table
          WHEN 'auth.users' THEN (SELECT u.name FROM auth.users u WHERE u.id = a.resource_id)
          WHEN 'auth.roles' THEN (SELECT r.name FROM auth.roles r WHERE r.id = a.resource_id)
          WHEN 'auth.permissions' THEN (SELECT p.action_name FROM auth.permissions p WHERE p.id = a.resource_id)
          WHEN 'reports.orders' THEN (SELECT 'PO ' || o.po_number FROM reports.orders o WHERE o.id = a.resource_id)
          WHEN 'reports.exceptions' THEN (SELECT 'PO ' || o.po_number FROM reports.exceptions e JOIN reports.orders o ON o.id = e.order_id WHERE e.id = a.resource_id)
          WHEN 'reports.uploads' THEN (SELECT u.file_name FROM reports.uploads u WHERE u.id = a.resource_id)
          WHEN 'claims.runs' THEN (SELECT 'Run #' || r.number FROM claims.runs r WHERE r.id = a.resource_id)
          WHEN 'claims.receipts' THEN (SELECT c.file_name FROM claims.receipts c WHERE c.id = a.resource_id)
          WHEN 'claims.flags' THEN (SELECT 'Run #' || r.number FROM claims.flags f JOIN claims.runs r ON r.id = f.run_id WHERE f.id = a.resource_id)
          WHEN 'claims.gst_rules' THEN (SELECT 'GST rule ' || COALESCE(g.claim_code, g.vendor_pattern) FROM claims.gst_rules g WHERE g.id = a.resource_id)
        END AS name
      ) resource ON true 
      WHERE (${filters.q} = '' OR a.action ILIKE ${like} OR f.type ILIKE ${like} OR actor.name ILIKE ${like} OR resource.name ILIKE ${like}
          OR a.id::text = ${filters.q} OR a.flow_id::text = ${filters.q} OR a.resource_id::text = ${filters.q} OR a.user_id::text = ${filters.q}
          OR (${emailIndex}::text IS NOT NULL AND (actor.email_blind_index = ${emailIndex} OR a.resource_id = (SELECT u.id FROM auth.users u WHERE u.email_blind_index = ${emailIndex}))))
        AND (${filters.outcome} = '' OR a.outcome = ${filters.outcome})
        AND (${filters.category} = '' OR split_part(f.type, '.', 1) = ${filters.category})
        AND (${since}::timestamptz IS NULL OR a.timestamp >= ${since}::timestamptz)
      ORDER BY CASE WHEN ${oldest} THEN a.seq END ASC, a.seq DESC
      LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
    `,
    sql`SELECT DISTINCT split_part(type, '.', 1) AS category FROM observatory.flows WHERE origin = 'server' ORDER BY 1`
  ]);

  const total = events[0]?.total ?? 0;
  const href = (target) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([key, value]) => value && value !== DEFAULTS[key]));
    if (target > 0) query.set('page', String(target + 1));

    return query.size ? `/admin/audit-logs?${query}` : '/admin/audit-logs';
  };
  return (
    <>
      <FilterBar
        path='/admin/audit-logs'
        filters={filters}
        defaults={DEFAULTS}
        placeholder='Search by event, flow, user, resource, exact email or ID'
        selects={[
          { key: 'outcome', label: 'Outcome', options: [['', 'Any outcome'], ['success', 'Success'], ['failure', 'Failure'], ['denied', 'Denied']] },
          { key: 'category', label: 'Category', options: [['', 'All categories'], ...categories.map(({ category }) => [category, category.charAt(0).toUpperCase() + category.slice(1)])] },
          { key: 'range', label: 'Time', options: [['all', 'All time'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']] },
          { key: 'sort', label: 'Sort', options: [['newest', 'Newest first'], ['oldest', 'Oldest first']] }
        ]} />
      <DataTable columns={columns} rows={events} rowKey={(event) => event.id} empty={filters.q || since || filters.outcome || filters.category ? 'No events match these filters.' : 'Nothing has been audited yet.'} />
      <Pagination page={page} pageSize={PAGE_SIZE} shown={events.length} total={total} noun='events' href={href} />
    </>
  );
};

const AuditLogsPage = ({ searchParams }) => {
  return (
    <>
      <header className='mb-6'>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Audit Logs</h1>
      </header>
      <Suspense fallback={<DataTableSkeleton rows={8} />}>
        <AuditLogList searchParams={searchParams} />
      </Suspense>
    </>
  );
};

export default AuditLogsPage;
