import DataTable, { DataTableSkeleton } from '@/components/DataTable';
import FilterBar from '@/components/FilterBar';
import Pagination from '@/components/Pagination';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ChevronRight, Upload } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import OrderStatus, { ORDER_STATUSES } from './OrderStatus';

export const metadata = { title: 'Exception Reports' };

const PAGE_SIZE = 25;
const DEFAULTS = { q: '', status: '', sort: 'action' };
const dateFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeZone: 'Asia/Singapore' });
const UPLOAD_LINK = 'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700';
const DOCUMENT_KINDS = [['REORDER', 'Re-order'], ['PO', 'PO'], ['SC', 'SC']];

const columns = [
  {
    label: 'PO',
    render: (order) => (
      <Link href={`/admin/exception-reports/${encodeURIComponent(order.po_number)}`} data-track='exception-reports.open-order' className='inline-flex cursor-pointer items-center gap-1 font-semibold text-brand-700 hover:underline'>
        {order.po_number}
        <ChevronRight className='size-3.5' />
      </Link>
    )
  },
  {
    label: 'Supplier',
    render: (order) => (
      <span className='block'>
        <span className='block text-neutral-900'>{order.supplier_name}</span>
        {order.supplier_code && <span className='block font-mono text-xs text-neutral-500'>{order.supplier_code}</span>}
      </span>
    )
  },
  { label: 'Status', render: (order) => <OrderStatus status={order.status} /> },
  {
    label: 'Open exceptions',
    render: (order) =>
      order.blocking || order.info
        ? (
          <span className='block'>
            {order.blocking > 0 && <span className='block font-medium text-red-700'>{order.blocking} blocking</span>}
            {order.info > 0 && <span className='block text-xs text-neutral-500'>{order.info} for information</span>}
          </span>
        )
        : <span className='text-neutral-400'>None</span>
  },
  {
    label: 'Documents',
    render: (order) => (
      <span className='inline-flex gap-1'>
        {DOCUMENT_KINDS.map(([kind, label]) => (
          <span
            key={kind}
            title={order.kinds.includes(kind) ? `${label} received` : `${label} not received`}
            className={`rounded px-1.5 py-0.5 text-xs font-medium ${order.kinds.includes(kind) ? 'bg-brand-50 text-brand-700' : 'bg-neutral-100 text-neutral-400 line-through'}`}>
            {label}
          </span>
        ))}
      </span>
    )
  },
  { label: 'Updated', className: 'whitespace-nowrap sm:text-right', render: (order) => dateFormat.format(order.updated_at) }
];

const readFilters = (params) => {
  const pick = (key, allowed) => (typeof params[key] === 'string' && (!allowed || allowed.includes(params[key])) ? params[key] : DEFAULTS[key]);
  return { q: pick('q').trim().slice(0, 100), status: pick('status', Object.keys(ORDER_STATUSES)), sort: pick('sort', ['action', 'newest', 'oldest']) };
};

const OrderList = async ({ searchParams }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'reports.read');

  const params = await searchParams;
  const filters = readFilters(params);
  const page = Math.max(0, Number.parseInt(params.page, 10) - 1 || 0);
  const like = `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`;

  const sql = neon(process.env.DATABASE_URL);
  const [orders, counts] = await Promise.all([
    sql`
      SELECT o.id, o.po_number, o.supplier_code, o.supplier_name, o.status, o.updated_at, count(*) OVER ()::int AS total,
        (SELECT coalesce(array_agg(DISTINCT d.kind::text), '{}') FROM reports.documents d WHERE d.order_id = o.id AND d.superseded_at IS NULL) AS kinds,
        counts.blocking, counts.info
      FROM reports.orders o
      LEFT JOIN LATERAL (SELECT c.id FROM reports.checks c WHERE c.order_id = o.id ORDER BY c.ran_at DESC LIMIT 1) latest ON true
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE e.severity = 'BLOCKING')::int AS blocking, count(*) FILTER (WHERE e.severity = 'INFO')::int AS info
        FROM reports.exceptions e WHERE e.check_id = latest.id AND e.status = 'OPEN'
      ) counts ON true
      WHERE (${filters.q} = '' OR o.po_number ILIKE ${like} OR o.supplier_name ILIKE ${like} OR o.supplier_code ILIKE ${like})
        AND (${filters.status} = '' OR o.status::text = ${filters.status})
      ORDER BY
        CASE WHEN ${filters.sort} = 'action' THEN array_position(ARRAY['EXCEPTIONS', 'AWAITING_SC', 'CLEARED', 'SENT_TO_ERP'], o.status::text) END,
        CASE WHEN ${filters.sort} = 'oldest' THEN o.updated_at END ASC, o.updated_at DESC
      LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
    `,
    sql`SELECT status::text, count(*)::int AS count FROM reports.orders GROUP BY status`
  ]);

  const tally = Object.fromEntries(counts.map(({ status, count }) => [status, count]));
  const total = orders[0]?.total ?? 0;
  const href = (target) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([key, value]) => value && value !== DEFAULTS[key]));
    if (target > 0) query.set('page', String(target + 1));

    return query.size ? `/admin/exception-reports?${query}` : '/admin/exception-reports';
  };

  return (
    <>
      <div className='mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4'>
        {Object.entries(ORDER_STATUSES).map(([status, [label]]) => {
          const active = filters.status === status;
          return (
            <Link
              key={status}
              href={active ? '/admin/exception-reports' : `/admin/exception-reports?status=${status}`}
              data-track='exception-reports.status-tile'
              className={`cursor-pointer rounded-xl border bg-white p-4 transition-colors ${active ? 'border-brand-500 ring-2 ring-brand-500/20' : 'border-neutral-200 hover:border-neutral-300'}`}>
              <span className='block text-xs font-medium text-neutral-500'>{label}</span>
              <span className={`mt-1 block text-2xl font-semibold tabular-nums ${status === 'EXCEPTIONS' && tally[status] ? 'text-red-700' : 'text-neutral-900'}`}>{tally[status] ?? 0}</span>
            </Link>
          );
        })}
      </div>
      <FilterBar
        path='/admin/exception-reports'
        filters={filters}
        defaults={DEFAULTS}
        placeholder='Search by PO number or supplier'
        selects={[
          { key: 'status', label: 'Status', options: [['', 'Any status'], ...Object.entries(ORDER_STATUSES).map(([status, [label]]) => [status, label])] },
          { key: 'sort', label: 'Sort', options: [['action', 'Needs action first'], ['newest', 'Recently updated'], ['oldest', 'Least recently updated']] }
        ]} />
      <DataTable
        columns={columns}
        rows={orders}
        rowKey={(order) => order.id}
        empty={filters.q || filters.status
          ? 'No orders match these filters.'
          : (
            <>
              <span className='block font-medium text-neutral-700'>No orders yet</span>
              <span className='mt-1 block'>{hasPermission(user, 'reports.review') ? "Upload an order's re-order report, PO or Sales Contract to start." : 'Orders appear here once Purchasing uploads their documents.'}</span>
              {hasPermission(user, 'reports.review') && (
                <Link href='/admin/exception-reports/upload' data-track='exception-reports.upload-empty' className={`${UPLOAD_LINK} mt-4`}>
                  <Upload className='size-4' />
                  Upload documents
                </Link>
              )}
            </>
          )} />
      <Pagination page={page} pageSize={PAGE_SIZE} shown={orders.length} total={total} noun='orders' href={href} />
    </>
  );
};

const UploadLink = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'reports.review')) return null;

  return (
    <Link href='/admin/exception-reports/upload' data-track='exception-reports.upload' className={UPLOAD_LINK}>
      <Upload className='size-4' />
      Upload documents
    </Link>
  );
};

const ExceptionReportsPage = ({ searchParams }) => {
  return (
    <>
      <header className='mb-6 flex flex-wrap items-end justify-between gap-4'>
        <div>
          <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Exception Reports</h1>
          <p className='mt-1 text-sm text-neutral-500'>Each order's re-order report, PO and supplier Sales Contract, checked against each other.</p>
        </div>
        <Suspense fallback={null}>
          <UploadLink />
        </Suspense>
      </header>
      <Suspense fallback={<DataTableSkeleton rows={6} />}>
        <OrderList searchParams={searchParams} />
      </Suspense>
    </>
  );
};

export default ExceptionReportsPage;
