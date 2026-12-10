import { actionLabel, ActorName, timeFormat } from '@/components/Observatory';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { valuesOf } from '../../modules/receipt';
import { displayDate, money } from '../../modules/values';
import RunStatus, { ROUTES } from '../../RunStatus';
import ClaimsTable from './ClaimsTable';
import { ConfirmAction, ShowChangesButton } from './RunActions';

export const metadata = { title: 'Run Info' };

const NUMBER = /^\d{1,9}$/;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const clockFormat = new Intl.DateTimeFormat('en-SG', { timeStyle: 'short', timeZone: 'Asia/Singapore' });
const dayAndClockFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' });
const dayFormat = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Singapore' });

const longDuration = (from, to) => {
  const seconds = Math.max(0, Math.round((new Date(to) - new Date(from)) / 1000));
  const parts = [
    [Math.floor(seconds / 3600), 'hour'],
    [Math.floor((seconds % 3600) / 60), 'minute'],
    [seconds % 60, 'second']
  ];
  return parts
    .filter(([count], index) => count > 0 || (index === 2 && seconds < 60))
    .map(([count, word]) => plural(count, word))
    .join(' ');
};
const completedAt = (from, to) => (dayFormat.format(from) === dayFormat.format(to) ? clockFormat : dayAndClockFormat).format(to);

const FIELD_COLUMNS = { amount: 'amount', gst: 'gst', gst_rate: 'gst', receipt_date: 'date', staff_id: 'ref', total: 'amount' };
// The receipt values behind each flagged field, which a reviewer can correct from the flag
const FLAG_VALUES = { amount: ['total', 'currency'], total: ['total', 'currency'], gst: ['gst'], gst_rate: ['gst'], receipt_date: ['date'] };
const VALUE_LABELS = { total: 'total paid', currency: 'currency', gst: 'GST amount', date: 'receipt date' };

const RunDetail = async ({ params }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'claims.read');

  const { number } = await params;
  if (!NUMBER.test(number)) notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [run] = await sql`
    SELECT r.*, creator.name AS creator_name, closer.name AS closer_name, c.id AS check_id, (SELECT min(ran_at) FROM claims.checks WHERE run_id = r.id) AS first_checked_at, c.ran_at, c.run_by, runner.name AS runner_name FROM claims.runs r
    LEFT JOIN auth.users creator ON creator.id = r.created_by
    LEFT JOIN auth.users closer ON closer.id = r.closed_by
    LEFT JOIN LATERAL (SELECT * FROM claims.checks WHERE run_id = r.id ORDER BY ran_at DESC LIMIT 1) c ON true
    LEFT JOIN auth.users runner ON runner.id = c.run_by
    WHERE r.number = ${Number(number)}
  `;
  if (!run) notFound();

  const [items, receipts, flags] = await Promise.all([
    sql`SELECT id, row_number, staff_id, staff_name, claim_name, claim_code, claim_ref, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, amount::float, gst_amount::float FROM claims.claim_items WHERE run_id = ${run.id} ORDER BY row_number`,
    sql`SELECT id, file_name, claim_item_id, claim_ref, staff_id, read_route, read_status, reading, corrections, ocr_cost_usd::float FROM claims.receipts WHERE run_id = ${run.id} ORDER BY file_name`,
    sql`
      SELECT f.*, resolver.name AS resolver_name FROM claims.flags f LEFT JOIN auth.users resolver ON resolver.id = f.resolved_by
      WHERE f.check_id = ${run.check_id} ORDER BY array_position(ARRAY['BLOCKING', 'WARNING', 'INFO'], f.severity::text), f.status DESC, f.claim_ref
    `
  ]);

  const locked = run.status === 'CLOSED';
  const canApprove = !locked && hasPermission(user, 'claims.approve');
  const canReview = !locked && hasPermission(user, 'claims.review');
  const open = flags.filter((flag) => flag.status === 'OPEN');
  const byItem = new Map(receipts.filter((receipt) => receipt.claim_item_id).map((receipt) => [receipt.claim_item_id, receipt]));
  const tones = (itemId, receiptId) =>
    open
      .filter((flag) => (itemId && flag.claim_item_id === itemId) || (receiptId && flag.receipt_id === receiptId))
      .reduce((found, flag) => {
        const column = FIELD_COLUMNS[flag.field] ?? (flag.type === 'NO_RECEIPT' ? 'receipt' : flag.type === 'DUPLICATE_RECEIPT' ? 'receipt' : null);
        if (column && found[column] !== 'BLOCKING') found[column] = flag.severity;

        return found;
      }, {});
  const describe = (receipt) => {
    const values = valuesOf(receipt.reading, receipt.corrections ?? {});
    const corrected = (field) => Boolean(receipt.corrections && field in receipt.corrections);
    return {
      id: receipt.id,
      file_name: receipt.file_name,
      route: receipt.read_route,
      reading: receipt.reading,
      values: [
        ['Vendor', values.vendor],
        ['Total', values.total == null ? null : money(values.total, values.currency), corrected('total') || corrected('currency')],
        ['Date', values.date && displayDate(values.date), corrected('date')],
        [values.taxKind && values.taxKind !== 'GST' ? values.taxKind : 'GST', values.gst == null ? 'None shown' : `${money(values.gst, values.currency)}${values.gstRate ? ` at ${values.gstRate}%` : ''}`, corrected('gst')],
        ['GST number', values.gstNumber],
        ['Read with', receipt.read_route ? ROUTES[receipt.read_route][0] : 'Entered by hand']
      ]
    };
  };

  // Values Textract was unsure of are taken as read, and only raised on the flags they cause
  const doubtOf = (receipt, field) => {
    if (receipt.corrections && field in receipt.corrections) return null;

    const read = receipt.reading?.fields?.find((candidate) => candidate.id === field);
    if (!receipt.reading) return field === 'total' ? { read: null, confidence: 0 } : null;

    return read && read.route !== 'accept' ? { read: read.read || null, confidence: read.confidence ?? 0 } : null;
  };
  const valuesFor = (flag, receipt) => {
    if (!receipt || !FLAG_VALUES[flag.field] || flag.status !== 'OPEN') return [];

    const values = valuesOf(receipt.reading, receipt.corrections ?? {});
    return FLAG_VALUES[flag.field].map((field) => ({
      field,
      label: VALUE_LABELS[field],
      current: values[field] == null ? '' : String(values[field]),
      doubt: doubtOf(receipt, field),
      corrected: Boolean(receipt.corrections && field in receipt.corrections)
    }));
  };
  const assumed = receipts.reduce((count, receipt) => count + ['total', 'date', 'currency', 'gst'].filter((field) => doubtOf(receipt, field)?.read).length, 0);

  const pairs = [...items.map((item) => ({ item, receipt: byItem.get(item.id) })), ...receipts.filter((receipt) => !receipt.claim_item_id).map((receipt) => ({ item: null, receipt }))];
  const rows = pairs.map(({ item, receipt }) => {
    const values = receipt ? valuesOf(receipt.reading, receipt.corrections ?? {}) : null;
    const own = flags.filter((flag) => (item && flag.claim_item_id === item.id) || (receipt && flag.receipt_id === receipt.id));
    const openOwn = own.filter((flag) => flag.status === 'OPEN' && flag.severity !== 'INFO');
    return {
      key: item?.id ?? receipt.id,
      ref: item?.claim_ref ?? null,
      detail: item ? [item.staff_id, item.staff_name, item.claim_code, item.claim_name].filter(Boolean).join(' · ') : null,
      tone: tones(item?.id, receipt?.id),
      severity: openOwn.some((flag) => flag.severity === 'BLOCKING') ? 'BLOCKING' : openOwn.length ? 'WARNING' : null,
      openCount: openOwn.length,
      resolvedCount: own.filter((flag) => flag.status !== 'OPEN').length,
      cells: {
        amount: { report: item && money(item.amount), receipt: values?.total != null ? money(values.total, values.currency) : null },
        gst: { report: item && (item.gst_amount ? money(item.gst_amount) : '-'), receipt: values && (values.gst != null ? `${values.taxKind && values.taxKind !== 'GST' ? `${values.taxKind} ` : ''}${values.gst.toFixed(2)}` : 'None') },
        date: { report: item && displayDate(item.receipt_date), receipt: values?.date ? displayDate(values.date) : null }
      },
      receipt: receipt ? describe(receipt) : null,
      flags: own.map(({ id, type, severity, status, message, expected, actual, field, resolution_note, resolver_name, resolved_by, resolved_at }) => ({
        id,
        receiptId: receipt?.id ?? null,
        values: valuesFor({ field, status }, receipt),
        type,
        severity,
        status,
        message,
        expected,
        actual,
        resolution_note,
        resolver_name,
        resolved_by,
        resolved_at
      }))
    };
  });

  return (
    <>
      <div className='mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-neutral-500'>
        <RunStatus status={run.status} />
        <span className='font-medium text-neutral-900'>{run.report_file_name}</span>
        <span>
          Started by <ActorName name={run.creator_name} id={run.created_by} /> on {timeFormat.format(run.started_at)}
        </span>
        {locked && (
          <span>
            Closed by <ActorName name={run.closer_name} id={run.closed_by} /> on {timeFormat.format(run.closed_at)}
          </span>
        )}
      </div>

      <div className='mb-4 flex flex-wrap justify-end gap-2'>
        <Suspense fallback={null}>
          <RunChanges runId={run.id} canAudit={hasPermission(user, 'observatory.audit_logs')} />
        </Suspense>
        {canReview && receipts.length > 0 && (
          <ConfirmAction url={`/api/claims/runs/${run.id}/check`} label='Check again' title={`Check Run #${run.number} again?`} track='expense-claims.recheck'>
            The claims are checked again with the current GST rules and exchange rates. Accepted and ignored problems that come back unchanged stay resolved.
          </ConfirmAction>
        )}
        {canApprove && run.status === 'CLEARED' && (
          <ConfirmAction url={`/api/claims/runs/${run.id}/close`} label='Close run' title={`Close Run #${run.number}?`} icon='lock' tone='primary' track='expense-claims.close'>
            Every claim matches or its differences were accepted. The run will be locked and can no longer be changed.
          </ConfirmAction>
        )}
      </div>

      <div className='mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1'>
        <p className='text-sm font-medium text-neutral-900'>{`${plural(items.length, 'claim')} in ${plural(receipts.length, 'receipt')}`}</p>
        {assumed > 0 && <p className='w-full text-sm text-neutral-600 sm:order-last'>{`${plural(assumed, 'value')} Textract was unsure of ${assumed === 1 ? 'was' : 'were'} taken as read; any that cause a flag are shown on it.`}</p>}
        <p className='text-sm text-neutral-600'>{run.first_checked_at ? `Completed in ${longDuration(run.started_at, run.first_checked_at)} at ${completedAt(run.started_at, run.first_checked_at)}` : 'Not checked yet'}</p>
      </div>

      <ClaimsTable rows={rows} runId={run.id} canApprove={canApprove} canReview={canReview} />
    </>
  );
};

/** Extra detail for some audit events */
const eventDetail = ({ action, diff }) =>
  ({
    CLAIM_RUN_STARTED: diff?.report?.to && `${diff.report.to}, ${diff.claims?.to ?? 0} claims`,
    RECEIPT_UPLOADED: diff?.file_name?.to,
    RECEIPT_READ: diff?.pages?.to != null && `Textract, ${diff.pages.to} ${diff.pages.to === 1 ? 'page' : 'pages'}`,
    CLAIM_CHECK_RUN: diff && `${diff.blocking?.to ?? 0} mismatches, ${diff.warnings?.to ?? 0} to check`,
    CLAIM_FLAG_ACCEPTED: diff?.resolution_note?.to,
    AWS_REQUEST_FAILED: diff?.error?.to,
    CLAIM_FLAG_IGNORED: diff?.resolution_note?.to
  })[action] || null;

const RunChanges = async ({ runId, canAudit }) => {
  const sql = neon(process.env.DATABASE_URL);
  const events = await sql`
    SELECT a.id, a.flow_id, a.timestamp, a.action, a.outcome, a.user_id, a.diff, u.name AS user_name FROM observatory.audit_logs a LEFT JOIN auth.users u ON u.id = a.user_id
    WHERE (a.resource_table = 'claims.runs' AND a.resource_id = ${runId})
      OR (a.resource_table = 'claims.flags' AND a.resource_id IN (SELECT id FROM claims.flags WHERE run_id = ${runId}))
      OR (a.resource_table = 'claims.receipts' AND a.resource_id IN (SELECT id FROM claims.receipts WHERE run_id = ${runId}) AND a.action <> 'RECEIPT_LINK_ISSUED')
    ORDER BY a.timestamp DESC LIMIT 100
  `;
  const changes = events.map((event) => ({
    id: event.id,
    flowId: canAudit ? event.flow_id : null,
    label: actionLabel(event.action),
    at: timeFormat.format(event.timestamp),
    userName: event.user_name,
    userId: event.user_id,
    outcome: event.outcome,
    detail: eventDetail(event)
  }));
  return <ShowChangesButton changes={changes} />;
};

const RunHeading = async ({ params }) => {
  const { number } = await params;
  return <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Run #{number}</h1>;
};

const RunPage = ({ params }) => {
  return (
    <>
      <header className='mb-4'>
        <Link href='/admin/expense-claims' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Expense Claims
        </Link>
        <Suspense fallback={<h1 className='mt-1 h-9 w-40 animate-pulse rounded bg-neutral-100' />}>
          <RunHeading params={params} />
        </Suspense>
      </header>
      <Suspense fallback={<div className='h-64 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <RunDetail params={params} />
      </Suspense>
    </>
  );
};

export default RunPage;
