import DataTable, { DataTableSkeleton } from '@/components/DataTable';
import FilterBar from '@/components/FilterBar';
import { ActorName } from '@/components/Observatory';
import Pagination from '@/components/Pagination';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ChevronRight, Plus, Scale } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import RunStatus, { RUN_STATUSES } from './RunStatus';

export const metadata = { title: 'Expense Claims' };

const PAGE_SIZE = 25;
const DEFAULTS = { q: '', status: '', sort: 'action' };
const dateFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' });
const PRIMARY_LINK = 'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700';
const SECONDARY_LINK = 'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-50';

const columns = [
  {
    label: 'Run',
    render: (run) => (
      <Link
        href={`/admin/expense-claims/runs/${run.number}`}
        data-track='expense-claims.open-run'
        className='inline-flex cursor-pointer items-center gap-1 font-semibold text-brand-700 after:absolute after:inset-0 after:cursor-pointer hover:underline'>
        {`Run #${run.number}`}
        <ChevronRight className='size-3.5' />
      </Link>
    )
  },
  {
    label: 'Started',
    render: (run) => (
      <span className='block'>
        <span className='block text-neutral-900'>
          <ActorName name={run.creator_name} id={run.created_by} />
        </span>
        <span className='block text-xs text-neutral-500'>{dateFormat.format(run.started_at)}</span>
      </span>
    )
  },
  { label: 'Status', render: (run) => <RunStatus status={run.status} /> },
  {
    label: 'Claims',
    render: (run) => (
      <span className='block'>
        <span className='block text-neutral-900'>{`${run.claim_count} ${run.claim_count === 1 ? 'claim' : 'claims'}`}</span>
        <span className='block text-xs text-neutral-500'>{`${run.receipt_count} ${run.receipt_count === 1 ? 'receipt' : 'receipts'}`}</span>
      </span>
    )
  },
  {
    label: 'Open flags',
    render: (run) =>
      run.blocking || run.warning
        ? (
          <span className='block'>
            {run.blocking > 0 && <span className='block font-medium text-red-700'>{`${run.blocking} ${run.blocking === 1 ? 'mismatch' : 'mismatches'}`}</span>}
            {run.warning > 0 && <span className='block text-xs text-amber-700'>{`${run.warning} to check`}</span>}
          </span>
        )
        : <span className='text-neutral-400'>{run.checked_at ? 'None' : 'Not checked'}</span>
  }
];

const readFilters = (params) => {
  const pick = (key, allowed) => (typeof params[key] === 'string' && (!allowed || allowed.includes(params[key])) ? params[key] : DEFAULTS[key]);
  return { q: pick('q').trim().slice(0, 100), status: pick('status', Object.keys(RUN_STATUSES)), sort: pick('sort', ['action', 'newest', 'oldest']) };
};

const RunList = async ({ searchParams }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'claims.read');

  const params = await searchParams;
  const filters = readFilters(params);
  const page = Math.max(0, Number.parseInt(params.page, 10) - 1 || 0);
  const like = `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`;
  const number = /^#?\d{1,9}$/.test(filters.q) ? Number(filters.q.replace('#', '')) : null;

  const sql = neon(process.env.DATABASE_URL);
  const [runs, counts] = await Promise.all([
    sql`
      SELECT r.id, r.number, r.status, r.started_at, r.checked_at, r.created_by, r.claim_count, r.receipt_count, u.name AS creator_name, count(*) OVER ()::int AS total,
        (SELECT count(*) FILTER (WHERE f.severity = 'BLOCKING')::int FROM claims.flags f WHERE f.run_id = r.id AND f.status = 'OPEN' AND f.check_id = (SELECT c.id FROM claims.checks c WHERE c.run_id = r.id ORDER BY c.ran_at DESC LIMIT 1)) AS blocking,
        (SELECT count(*) FILTER (WHERE f.severity = 'WARNING')::int FROM claims.flags f WHERE f.run_id = r.id AND f.status = 'OPEN' AND f.check_id = (SELECT c.id FROM claims.checks c WHERE c.run_id = r.id ORDER BY c.ran_at DESC LIMIT 1)) AS warning
      FROM claims.runs r LEFT JOIN auth.users u ON u.id = r.created_by
      WHERE (${filters.q} = '' OR r.number = ${number} OR u.name ILIKE ${like} OR r.report_file_name ILIKE ${like}
          OR EXISTS (SELECT 1 FROM claims.claim_items i WHERE i.run_id = r.id AND (i.claim_ref ILIKE ${like} OR i.staff_id ILIKE ${like} OR i.staff_name ILIKE ${like})))
        AND (${filters.status} = '' OR r.status::text = ${filters.status})
      ORDER BY
        CASE WHEN ${filters.sort} = 'action' THEN array_position(ARRAY['NEEDS_REVIEW', 'READING', 'CLEARED', 'CLOSED'], r.status::text) END,
        CASE WHEN ${filters.sort} = 'oldest' THEN r.started_at END ASC, r.started_at DESC
      LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
    `,
    sql`SELECT status::text, count(*)::int AS count FROM claims.runs GROUP BY status`
  ]);

  const tally = Object.fromEntries(counts.map(({ status, count }) => [status, count]));
  const total = runs[0]?.total ?? 0;
  const href = (target) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([key, value]) => value && value !== DEFAULTS[key]));
    if (target > 0) query.set('page', String(target + 1));

    return query.size ? `/admin/expense-claims?${query}` : '/admin/expense-claims';
  };

  return (
    <>
      <div className='mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4'>
        {Object.entries(RUN_STATUSES).map(([status, [label]]) => {
          const active = filters.status === status;
          return (
            <Link
              key={status}
              href={active ? '/admin/expense-claims' : `/admin/expense-claims?status=${status}`}
              data-track='expense-claims.status-tile'
              className={`cursor-pointer rounded-xl border bg-white p-4 transition-colors ${active ? 'border-brand-500 ring-2 ring-brand-500/20' : 'border-neutral-200 hover:border-neutral-300'}`}>
              <span className='block text-xs font-medium text-neutral-500'>{label}</span>
              <span className={`mt-1 block text-2xl font-semibold tabular-nums ${status === 'NEEDS_REVIEW' && tally[status] ? 'text-red-700' : 'text-neutral-900'}`}>{tally[status] ?? 0}</span>
            </Link>
          );
        })}
      </div>
      <FilterBar
        path='/admin/expense-claims'
        filters={filters}
        defaults={DEFAULTS}
        placeholder='Search by run number, claim ref, staff or report'
        selects={[
          { key: 'status', label: 'Status', options: [['', 'Any status'], ...Object.entries(RUN_STATUSES).map(([status, [label]]) => [status, label])] },
          {
            key: 'sort',
            label: 'Sort',
            options: [
              ['action', 'Needs action first'],
              ['newest', 'Newest first'],
              ['oldest', 'Oldest first']
            ]
          }
        ]} />
      <DataTable
        columns={columns}
        rows={runs}
        rowKey={(run) => run.id}
        rowClassName='relative'
        empty={filters.q || filters.status
          ? (
            'No runs match these filters.'
          )
          : (
            <>
              <span className='block font-medium text-neutral-700'>No runs yet</span>
              <span className='mt-1 block'>{hasPermission(user, 'claims.review') ? 'Start a run with an InfoTech claim report and its receipts.' : 'Runs appear here once Finance checks a claim report.'}</span>
              {hasPermission(user, 'claims.review') && (
                <Link href='/admin/expense-claims/new' data-track='expense-claims.new-empty' className={`${PRIMARY_LINK} mt-4`}>
                  <Plus className='size-4' />
                  New Run
                </Link>
              )}
            </>
          )} />
      <Pagination page={page} pageSize={PAGE_SIZE} shown={runs.length} total={total} noun='runs' href={href} />
    </>
  );
};

const HeaderLinks = async () => {
  await connection();
  const user = await getUser();
  return (
    <div className='flex flex-wrap gap-2'>
      <Link href='/admin/expense-claims/gst-rules' data-track='expense-claims.gst-rules' className={SECONDARY_LINK}>
        <Scale className='size-4' />
        GST rules
      </Link>
      {hasPermission(user, 'claims.review') && (
        <Link href='/admin/expense-claims/new' data-track='expense-claims.new' className={PRIMARY_LINK}>
          <Plus className='size-4' />
          New Run
        </Link>
      )}
    </div>
  );
};

const ExpenseClaimsPage = ({ searchParams }) => {
  return (
    <>
      <header className='mb-6 flex flex-wrap items-end justify-between gap-4'>
        <div>
          <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Expense Claims</h1>
          <p className='mt-1 text-sm text-neutral-500'>InfoTech claim reports checked against their receipts: amounts, currency and GST.</p>
        </div>
        <Suspense fallback={null}>
          <HeaderLinks />
        </Suspense>
      </header>
      <Suspense fallback={<DataTableSkeleton rows={6} />}>
        <RunList searchParams={searchParams} />
      </Suspense>
    </>
  );
};

export default ExpenseClaimsPage;
