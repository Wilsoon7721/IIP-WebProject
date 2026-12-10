import { Badge } from '@/components/DataTable';
import { actionLabel, ActorName, ClickRow, FlowStatusBadge, formatDuration, OutcomeBadge, timeFormat } from '@/components/Observatory';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ArrowLeft, ChevronRight, GitBranch, ScrollText } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'Flow' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FLOWS = 300;
const MAX_CLICKS = 1000;
const ID_FIELDS = { role_ids: 'roles', permission_ids: 'permissions', user_ids: 'users' };

const duration = (flow) => (flow.ended_at ? formatDuration(flow.started_at, flow.ended_at) : 'Still open');

/** One side of a diff; id arrays are shown by name, and ids that no longer exist by their first 8 characters */
const DiffValue = ({ field, value, names }) => {
  if (value === undefined) return <span className='text-neutral-300'>—</span>;
  if (value === null || (Array.isArray(value) && !value.length)) return <span className='text-neutral-400'>None</span>;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    const lookup = names[ID_FIELDS[field]] ?? {};
    return (
      <span className='inline-flex flex-wrap gap-1'>
        {value.map((item) => <Badge key={String(item)}>{lookup[item] ?? (typeof item === 'string' ? item.slice(0, 8) : String(item))}</Badge>)}
      </span>
    );
  }

  return <span className='break-words'>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</span>;
};

const Diff = ({ diff, names }) => {
  return (
    <table className='mt-2 w-full table-fixed text-left text-xs'>
      <thead className='text-neutral-400'>
        <tr>
          <th className='w-1/4 pb-1 font-medium'>Field</th>
          <th className='pb-1 font-medium'>Before</th>
          <th className='pb-1 font-medium'>After</th>
        </tr>
      </thead>
      <tbody className='align-top text-neutral-700'>
        {Object.entries(diff).map(([field, change]) => (
          <tr key={field} className='border-t border-neutral-100'>
            <td className='py-1 pr-2 font-mono text-neutral-500'>{field}</td>
            {change?.redacted
              ? <td colSpan={2} className='py-1 text-neutral-400 italic'>Changed, value redacted</td>
              : (
                <>
                  <td className='py-1 pr-2'>
                    <DiffValue field={field} value={change?.from} names={names} />
                  </td>
                  <td className='py-1'>
                    <DiffValue field={field} value={change?.to} names={names} />
                  </td>
                </>
              )}
          </tr>
        ))}
      </tbody>
    </table>
  );
};

const AuditRow = ({ event, names }) => {
  return (
    <div className='rounded-lg border border-neutral-200 bg-white p-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <ScrollText className='size-4 shrink-0 text-brand-600' />
        <span className='text-sm font-medium text-neutral-900'>{actionLabel(event.action)}</span>
        <OutcomeBadge outcome={event.outcome} />
        <time className='ml-auto text-xs text-neutral-500 tabular-nums'>{timeFormat.format(event.timestamp)}</time>
      </div>
      <p className='mt-1 text-xs text-neutral-500'>
        <code className='font-mono'>{event.action}</code>
        {event.resource_table && (
          <>
            {' on '}
            <span className='text-neutral-700'>{event.resource_name ?? 'a deleted record'}</span> ({event.resource_table.replace('auth.', '')})
          </>
        )}
        {event.user_id && (
          <>
            {' by '}
            <ActorName name={event.actor_name} id={event.user_id} />
          </>
        )}
      </p>
      {event.diff && Object.keys(event.diff).length > 0 && <Diff diff={event.diff} names={names} />}
    </div>
  );
};

/** A flow's audit events, clicks and child flows in time order, with each child nested the same way */
const FlowNode = ({ flow, flows, audits, clicks, names, root = false }) => {
  const items = [
    ...audits.filter((event) => event.flow_id === flow.id).map((event) => ({ at: event.timestamp, key: `a${event.id}`, node: <AuditRow event={event} names={names} /> })),
    ...clicks.filter((click) => click.flow_id === flow.id).map((click) => ({ at: click.timestamp, key: `c${click.id}`, node: <ClickRow click={click} /> })),
    ...flows.filter((child) => child.parent_flow_id === flow.id).map((child) => ({
      at: child.started_at,
      key: `f${child.id}`,
      node: <FlowNode flow={child} flows={flows} audits={audits} clicks={clicks} names={names} />
    }))
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  const body = items.length
    ? <ul className='space-y-2'>{items.map((item) => <li key={item.key}>{item.node}</li>)}</ul>
    : <p className='text-xs text-neutral-400'>Nothing recorded in this flow.</p>;
  if (root) return body;

  return (
    <details open className='rounded-lg border border-neutral-200 bg-neutral-50/60'>
      <summary className='flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-sm hover:bg-neutral-100'>
        <GitBranch className='size-4 shrink-0 text-neutral-400' />
        <Link href={`/admin/audit-logs/flows/${flow.id}`} className='cursor-pointer font-mono text-xs font-medium text-brand-700 hover:underline'>
          {flow.type}
        </Link>
        <Badge>{flow.origin}</Badge>
        <FlowStatusBadge status={flow.status} />
        <span className='ml-auto text-xs text-neutral-500'>{duration(flow)}</span>
      </summary>
      <div className='border-t border-neutral-200 p-3'>{body}</div>
    </details>
  );
};

const FlowDetail = async ({ params }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'observatory.audit_logs');

  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [ancestors, flows] = await Promise.all([
    sql`
      WITH RECURSIVE up AS (
        SELECT f.id, f.type, f.parent_flow_id, 0 AS depth FROM observatory.flows f WHERE f.id = ${id}
        UNION ALL SELECT p.id, p.type, p.parent_flow_id, up.depth + 1 FROM observatory.flows p JOIN up ON p.id = up.parent_flow_id WHERE up.depth < 20
      )
      SELECT id, type FROM up WHERE depth > 0 ORDER BY depth DESC
    `,
    sql`
      WITH RECURSIVE down AS (
        SELECT f.id, f.type, f.origin, f.status, f.started_at, f.ended_at, f.parent_flow_id, f.user_id, 0 AS depth FROM observatory.flows f WHERE f.id = ${id}
        UNION ALL
        SELECT c.id, c.type, c.origin, c.status, c.started_at, c.ended_at, c.parent_flow_id, c.user_id, down.depth + 1 FROM observatory.flows c JOIN down ON c.parent_flow_id = down.id WHERE down.depth < 10
      )
      SELECT down.*, u.name AS actor_name FROM down LEFT JOIN auth.users u ON u.id = down.user_id ORDER BY down.depth, down.started_at LIMIT ${MAX_FLOWS + 1}
    `
  ]);
  const flow = flows.find((row) => row.id === id);
  if (!flow) notFound();

  const ids = flows.map((row) => row.id);
  const canSeeClicks = hasPermission(user, 'observatory.clickstream');
  const [audits, clicks, roles, permissions] = await Promise.all([
    sql`
      SELECT a.id, a.flow_id, a.timestamp, a.action, a.outcome, a.user_id, a.resource_table, a.diff, actor.name AS actor_name,
        CASE a.resource_table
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
        END AS resource_name
      FROM observatory.audit_logs a LEFT JOIN auth.users actor ON actor.id = a.user_id
      WHERE a.flow_id = ANY(${ids}::uuid[]) ORDER BY a.seq
    `,
    canSeeClicks ? sql`SELECT id, flow_id, timestamp, event_type, target_element, metadata FROM observatory.clickstream_events WHERE flow_id = ANY(${ids}::uuid[]) ORDER BY seq LIMIT ${MAX_CLICKS + 1}` : [],
    sql`SELECT id, name FROM auth.roles`,
    sql`SELECT id, action_name FROM auth.permissions`
  ]);
  const userIds = [...new Set(audits.flatMap((event) => [event.diff?.user_ids?.from, event.diff?.user_ids?.to].flat().filter(Boolean)))];
  const users = userIds.length ? await sql`SELECT id, name FROM auth.users WHERE id = ANY(${userIds}::uuid[])` : [];
  const names = {
    roles: Object.fromEntries(roles.map((role) => [role.id, role.name])),
    permissions: Object.fromEntries(permissions.map((permission) => [permission.id, permission.action_name])),
    users: Object.fromEntries(users.map((row) => [row.id, row.name]))
  };

  return (
    <>
      <div className='mb-4 rounded-xl border border-neutral-200 bg-white p-4 sm:p-5'>
        {ancestors.length > 0 && (
          <nav aria-label='Parent flows' className='mb-3 flex flex-wrap items-center gap-1 text-xs text-neutral-500'>
            {ancestors.map((ancestor) => (
              <span key={ancestor.id} className='inline-flex items-center gap-1'>
                <Link href={`/admin/audit-logs/flows/${ancestor.id}`} className='cursor-pointer font-mono hover:text-brand-700 hover:underline'>
                  {ancestor.type}
                </Link>
                <ChevronRight className='size-3' />
              </span>
            ))}
            <span className='font-mono text-neutral-900'>{flow.type}</span>
          </nav>
        )}
        <div className='flex flex-wrap items-center gap-2'>
          <h2 className='font-mono text-lg font-semibold text-neutral-900'>{flow.type}</h2>
          <Badge>{flow.origin}</Badge>
          <FlowStatusBadge status={flow.status} />
        </div>
        <dl className='mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4'>
          {[
            ['Actor', <ActorName key='actor' name={flow.actor_name} id={flow.user_id} />],
            ['Started', timeFormat.format(flow.started_at)],
            ['Duration', duration(flow)],
            ['Flow id', <code key='id' className='font-mono text-xs break-all'>{flow.id}</code>]
          ].map(([label, value]) => (
            <div key={label} className='min-w-0'>
              <dt className='text-xs text-neutral-500'>{label}</dt>
              <dd className='text-neutral-900'>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {!canSeeClicks && <p className='mb-3 text-xs text-neutral-500'>Page views and clicks are hidden; they need the observatory.clickstream permission.</p>}
      {(flows.length > MAX_FLOWS || clicks.length > MAX_CLICKS) && (
        <p className='mb-3 text-xs text-amber-800'>
          This flow is large, so only the first {flows.length > MAX_FLOWS && `${MAX_FLOWS} nested flows`}
          {flows.length > MAX_FLOWS && clicks.length > MAX_CLICKS && ' and '}
          {clicks.length > MAX_CLICKS && `${MAX_CLICKS} page views and clicks`} are shown. Open a nested flow to see the rest of it.
        </p>
      )}
      <FlowNode root flow={flow} flows={flows.slice(0, MAX_FLOWS)} audits={audits} clicks={clicks.slice(0, MAX_CLICKS)} names={names} />
    </>
  );
};

const FlowPage = ({ params }) => {
  return (
    <>
      <header className='mb-6'>
        <Link href='/admin/audit-logs' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Audit Logs
        </Link>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Flow</h1>
      </header>
      <Suspense fallback={<div className='h-40 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <FlowDetail params={params} />
      </Suspense>
    </>
  );
};

export default FlowPage;
