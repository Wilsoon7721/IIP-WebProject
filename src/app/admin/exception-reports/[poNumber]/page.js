import { Badge } from '@/components/DataTable';
import { ActorName, timeFormat } from '@/components/Observatory';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ArrowLeft, CircleAlert, CircleCheck, FileSpreadsheet, FileText, Info, Mail, Upload } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import OrderStatus from '../OrderStatus';
import { ExceptionActions, SendToErpButton, SupplierEmailButton } from './OrderActions';

export const metadata = { title: 'Order tally' };

const PO_NUMBER = /^[\w-]{1,40}$/;
const dateFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeZone: 'Asia/Singapore' });
const EXCEPTION_LABELS = {
  PRICE_MISMATCH: 'Unit price differs',
  QTY_MISMATCH: 'Quantity differs',
  CURRENCY_MISMATCH: 'Currency differs',
  DATE_MISMATCH: 'Delivery date differs',
  MISSING_ITEM: 'Item missing from the SC',
  EXTRA_ITEM: 'Item not on the PO',
  REORDER_QTY_DIFF: 'PO quantity differs from the re-order',
  NOT_ON_PO: 'Re-order item not on the PO',
  VARIATION_CLAUSE: 'Variation clause'
};
const DOCUMENTS = [
  { kind: 'REORDER', label: 'Re-order report', icon: FileSpreadsheet },
  { kind: 'PO', label: 'Purchase order', icon: FileText },
  { kind: 'SC', label: 'Sales Contract', icon: Mail }
];

const number = (value) => (value == null ? null : Number(value));
const quantity = (line) => (line?.quantity == null ? null : `${number(line.quantity).toLocaleString('en-SG')} ${line.unit ?? ''}`.trim());
const price = (line) => (line?.unit_price == null ? null : `${line.currency ?? ''} ${number(line.unit_price).toLocaleString('en-SG', { minimumFractionDigits: 2 })}`.trim());
const size = (line) => (line.width_mm && line.length_mm ? `${number(line.width_mm)} x ${number(line.length_mm)} mm` : null);
const sizeKey = (line) => [number(line.gsm), number(line.width_mm), number(line.length_mm)].join('|');

/** Lays the three documents' lines side by side */
const pairLines = (lines) => {
  const of = (kind) => lines.filter((line) => line.kind === kind);
  const reorder = of('REORDER');
  const sc = of('SC');
  const used = new Set();
  const take = (candidates, match) => {
    const found = candidates.find((line) => !used.has(line.id) && match(line));
    if (found) used.add(found.id);

    return found ?? null;
  };
  const rows = of('PO').map((po) => ({
    key: po.id,
    po,
    reorder: take(reorder, (line) => line.matched_line_id === po.id || (po.stock_code && line.stock_code === po.stock_code)),
    sc: take(sc, (line) => line.matched_line_id === po.id || sizeKey(line) === sizeKey(po))
  }));
  const leftover = [...reorder, ...sc].filter((line) => !used.has(line.id)).map((line) => ({ key: line.id, po: null, reorder: line.kind === 'REORDER' ? line : null, sc: line.kind === 'SC' ? line : null }));
  return [...rows, ...leftover];
};

const DocumentCard = ({ label, icon: Icon, document }) => {
  if (!document)
    return (
      <div className='rounded-xl border border-dashed border-neutral-300 bg-white p-4'>
        <div className='flex items-center gap-2 text-sm font-medium text-neutral-500'>
          <Icon className='size-4' />
          {label}
        </div>
        <p className='mt-2 text-sm text-neutral-400'>Not received yet</p>
      </div>
    );

  return (
    <div className='rounded-xl border border-neutral-200 bg-white p-4'>
      <div className='flex items-center gap-2 text-sm font-medium text-neutral-900'>
        <Icon className='size-4 text-brand-600' />
        {label}
        {document.revision > 1 && <Badge>Rev {document.revision}</Badge>}
      </div>
      <dl className='mt-3 space-y-1.5 text-sm'>
        {[
          ['Reference', document.reference],
          ['Issued', document.issued_on && dateFormat.format(document.issued_on)],
          ['Seller', document.seller_name],
          ['Currency', document.currency],
          ['Shipment', document.shipment_text]
        ]
          .filter(([, value]) => value)
          .map(([term, value]) => (
            <div key={term} className='flex justify-between gap-3'>
              <dt className='shrink-0 text-neutral-500'>{term}</dt>
              <dd className='text-right text-neutral-900'>{value}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
};

const ExceptionCard = ({ exception, canApprove }) => {
  const blocking = exception.severity === 'BLOCKING';
  const Icon = blocking ? CircleAlert : Info;
  return (
    <li className={`rounded-xl border p-4 ${blocking ? 'border-red-200 bg-red-50/60' : 'border-amber-200 bg-amber-50/50'}`}>
      <div className='flex flex-wrap items-center gap-2'>
        <Icon className={`size-4 shrink-0 ${blocking ? 'text-red-600' : 'text-amber-600'}`} />
        <span className='font-medium text-neutral-900'>{EXCEPTION_LABELS[exception.type] ?? exception.type}</span>
        <Badge tone={blocking ? 'danger' : 'warning'}>{blocking ? 'Blocking' : 'Information'}</Badge>
        {exception.status !== 'OPEN' && <Badge tone='brand'>{exception.status === 'ACCEPTED' ? 'Accepted' : 'Resolved'}</Badge>}
        {exception.stock_code && <code className='ml-auto font-mono text-xs text-neutral-500'>{exception.stock_code}</code>}
      </div>
      <p className='mt-2 text-sm text-neutral-700'>{exception.message}</p>
      {(exception.expected || exception.actual) && (
        <dl className='mt-3 grid gap-2 text-sm sm:grid-cols-2'>
          {[
            ['Expected', exception.expected],
            ['Found', exception.actual]
          ]
            .filter(([, value]) => value)
            .map(([term, value]) => (
              <div key={term} className='rounded-lg bg-white/70 px-3 py-2 ring-1 ring-neutral-200'>
                <dt className='text-xs text-neutral-500'>{term}</dt>
                <dd className='font-medium break-words text-neutral-900'>{value}</dd>
              </div>
            ))}
        </dl>
      )}
      {(exception.resolution_note || canApprove) && (
        <div className='mt-3 flex flex-wrap items-center justify-between gap-2'>
          <p className='text-xs text-neutral-500'>
            {exception.resolution_note && (
              <>
                Accepted by <ActorName name={exception.resolver_name} id={exception.resolved_by} />
                {exception.resolved_at && ` on ${dateFormat.format(exception.resolved_at)}`}: {exception.resolution_note}
              </>
            )}
          </p>
          {canApprove && <ExceptionActions exception={exception} label={EXCEPTION_LABELS[exception.type] ?? exception.type} />}
        </div>
      )}
    </li>
  );
};

/** One cell per document, coloured using severity */
const TallyCell = ({ value, flag }) => {
  const tones = { BLOCKING: 'bg-red-50 font-semibold text-red-700', INFO: 'bg-amber-50 text-amber-800' };
  return <td className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${flag ? tones[flag] : 'text-neutral-700'}`}>{value ?? <span className='text-neutral-300'>—</span>}</td>;
};

const LineTable = ({ rows, flagsFor }) => (
  <div className='overflow-x-auto'>
    <table className='w-full text-sm'>
      <thead className='border-b border-neutral-200 bg-neutral-50 text-xs font-medium tracking-wider text-neutral-500 uppercase'>
        <tr>
          <th rowSpan={2} className='px-4 py-2 text-left font-medium'>
            Item
          </th>
          <th colSpan={3} className='border-l border-neutral-200 px-3 pt-2 text-center font-medium'>
            Quantity
          </th>
          <th colSpan={3} className='border-l border-neutral-200 px-3 pt-2 text-center font-medium'>
            Unit price
          </th>
        </tr>
        <tr className='text-[11px] normal-case'>
          {['Re-order', 'PO', 'SC', 'Re-order', 'PO', 'SC'].map((label, index) => (
            <th key={index} className={`px-3 pb-2 text-right font-medium ${index % 3 === 0 ? 'border-l border-neutral-200' : ''}`}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className='divide-y divide-neutral-100'>
        {rows.map((row) => {
          const line = row.po ?? row.reorder ?? row.sc;
          const flags = flagsFor(row);
          return (
            <tr key={row.key} className='align-top'>
              <td className='px-4 py-2.5'>
                <span className='block font-medium text-neutral-900'>{line.stock_code ?? line.grade ?? line.description}</span>
                <span className='block text-xs text-neutral-500'>{[line.grade, line.gsm && `${number(line.gsm)} GSM`, size(line)].filter(Boolean).join(' · ')}</span>
                {!row.po && <span className='mt-1 block text-xs font-medium text-red-700'>Not on the PO</span>}
              </td>
              <TallyCell value={quantity(row.reorder)} flag={flags.quantity?.REORDER} />
              <TallyCell value={quantity(row.po)} flag={flags.quantity?.PO} />
              <TallyCell value={quantity(row.sc)} flag={flags.quantity?.SC} />
              <TallyCell value={price(row.reorder)} flag={flags.unit_price?.REORDER} />
              <TallyCell value={price(row.po)} flag={flags.unit_price?.PO} />
              <TallyCell value={price(row.sc)} flag={flags.unit_price?.SC} />
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);

const OrderTally = async ({ params }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'reports.read');

  const { poNumber } = await params;
  const po = decodeURIComponent(poNumber);
  if (!PO_NUMBER.test(po)) notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [order] = await sql`
    SELECT o.*, creator.name AS creator_name, c.id AS check_id, c.ran_at, c.run_by, runner.name AS runner_name FROM reports.orders o
    LEFT JOIN auth.users creator ON creator.id = o.created_by
    LEFT JOIN LATERAL (SELECT * FROM reports.checks WHERE order_id = o.id ORDER BY ran_at DESC LIMIT 1) c ON true
    LEFT JOIN auth.users runner ON runner.id = c.run_by
    WHERE o.po_number = ${po}
  `;
  if (!order) notFound();

  const [documents, lines, exceptions] = await Promise.all([
    sql`SELECT DISTINCT ON (kind) * FROM reports.documents WHERE order_id = ${order.id} AND superseded_at IS NULL ORDER BY kind, revision DESC`,
    sql`
      SELECT l.*, d.kind::text AS kind FROM reports.document_lines l
      JOIN (SELECT DISTINCT ON (kind) id, kind FROM reports.documents WHERE order_id = ${order.id} AND superseded_at IS NULL ORDER BY kind, revision DESC) d ON d.id = l.document_id
      ORDER BY l.line_no
    `,
    sql`
      SELECT e.*, coalesce(pl.stock_code, rl.stock_code) AS stock_code, resolver.name AS resolver_name FROM reports.exceptions e LEFT JOIN auth.users resolver ON resolver.id = e.resolved_by
      LEFT JOIN reports.document_lines pl ON pl.id = e.po_line_id LEFT JOIN reports.document_lines rl ON rl.id = e.reorder_line_id
      WHERE e.check_id = ${order.check_id}
      ORDER BY e.severity, e.created_at
    `
  ]);

  const byKind = Object.fromEntries(documents.map((document) => [document.kind, document]));
  const rows = pairLines(lines);
  const open = exceptions.filter((exception) => exception.status === 'OPEN');
  const blocking = open.filter((exception) => exception.severity === 'BLOCKING').length;

  const flagsFor = (row) => {
    const ids = [row.po?.id, row.reorder?.id, row.sc?.id].filter(Boolean);
    return exceptions
      .filter((exception) => exception.status === 'OPEN' && [exception.po_line_id, exception.reorder_line_id, exception.sc_line_id].some((id) => ids.includes(id)))
      .reduce((flags, exception) => {
        const kinds = exception.type === 'REORDER_QTY_DIFF' ? ['REORDER', 'PO'] : exception.type.startsWith('NOT_ON') ? ['REORDER'] : ['PO', 'SC'];
        const field = { ...flags[exception.field] };
        for (const kind of kinds) if (field[kind] !== 'BLOCKING') field[kind] = exception.severity;

        return { ...flags, [exception.field]: field };
      }, {});
  };
  const locked = order.status === 'SENT_TO_ERP';
  const accepted = exceptions.filter((exception) => exception.status === 'ACCEPTED' && exception.severity === 'BLOCKING').length;
  const canApprove = !locked && hasPermission(user, 'reports.approve');
  const canReview = !locked && hasPermission(user, 'reports.review');
  const toEmail = open.filter((exception) => exception.severity === 'BLOCKING').map((exception) => ({ ...exception, label: EXCEPTION_LABELS[exception.type] ?? exception.type }));
  const flagged = rows.filter((row) => Object.keys(flagsFor(row)).length || !row.po);
  const tallied = rows.filter((row) => !flagged.includes(row));

  return (
    <>
      <div className='mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-neutral-500'>
        <OrderStatus status={order.status} />
        <span className='font-medium text-neutral-900'>{order.supplier_name}</span>
        {order.supplier_code && <code className='font-mono text-xs'>{order.supplier_code}</code>}
        <span>
          Opened by <ActorName name={order.creator_name} id={order.created_by} /> on {dateFormat.format(order.created_at)}
        </span>
      </div>

      {order.check_id
        ? (
          <div className={`mb-6 flex items-start gap-3 rounded-xl border p-4 ${blocking ? 'border-red-200 bg-red-50' : 'border-brand-200 bg-brand-50'}`}>
            {blocking ? <CircleAlert className='mt-0.5 size-5 shrink-0 text-red-600' /> : <CircleCheck className='mt-0.5 size-5 shrink-0 text-brand-600' />}
            <div className='min-w-0 text-sm'>
              <p className={`font-semibold ${blocking ? 'text-red-800' : 'text-brand-800'}`}>
                {blocking
                  ? `${blocking} blocking ${blocking === 1 ? 'exception needs' : 'exceptions need'} attention before this order can go to the ERP`
                  : locked
                  ? 'Sent to the ERP'
                  : accepted
                  ? `No blocking exceptions left: ${accepted} accepted with a reason`
                  : 'All three documents tally'}
              </p>
              <p className='mt-0.5 text-neutral-600'>
                {open.length - blocking > 0 && `${open.length - blocking} for information. `}
                Checked {timeFormat.format(order.ran_at)} by <ActorName name={order.runner_name} id={order.run_by} />.
              </p>
            </div>
          </div>
        )
        : <div className='mb-6 rounded-xl border border-dashed border-neutral-300 bg-white p-4 text-sm text-neutral-500'>Not checked yet. The check runs once the Sales Contract arrives.</div>}

      {(canReview || (canApprove && order.status === 'CLEARED')) && (
        <div className='-mt-3 mb-6 flex flex-wrap justify-end gap-2'>
          {canReview && (
            <Link
              href={`/admin/exception-reports/upload?po=${encodeURIComponent(order.po_number)}`}
              data-track='exception-reports.upload-revision'
              className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-50'>
              <Upload className='size-4' />
              {byKind.SC ? 'Upload a revision' : 'Upload the Sales Contract'}
            </Link>
          )}
          {canReview && toEmail.length > 0 && (
            <SupplierEmailButton
              order={{ po_number: order.po_number, supplier_name: order.supplier_name, seller: byKind.SC?.seller_name, sc_reference: byKind.SC?.reference, po_reference: byKind.PO?.reference }}
              exceptions={toEmail} />
          )}
          {canApprove && order.status === 'CLEARED' && <SendToErpButton orderId={order.id} poNumber={order.po_number} />}
        </div>
      )}

      <div className='mb-6 grid gap-3 md:grid-cols-3'>
        {DOCUMENTS.map(({ kind, label, icon }) => <DocumentCard key={kind} label={label} icon={icon} document={byKind[kind]} />)}
      </div>

      {exceptions.length > 0 && (
        <section className='mb-6'>
          <h2 className='mb-3 text-sm font-semibold text-neutral-900'>Exceptions</h2>
          <ul className='space-y-3'>
            {exceptions.map((exception) => <ExceptionCard key={exception.id} exception={exception} canApprove={canApprove} />)}
          </ul>
        </section>
      )}

      <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
        <h2 className='border-b border-neutral-200 px-4 py-3 text-sm font-semibold text-neutral-900'>Line tally</h2>
        {rows.length === 0 && <p className='px-4 py-8 text-center text-sm text-neutral-500'>No lines yet.</p>}
        {flagged.length > 0 && <LineTable rows={flagged} flagsFor={flagsFor} />}
        {tallied.length > 0 && (
          <details open={flagged.length === 0} className='group border-t border-neutral-200 first:border-t-0'>
            <summary className='flex cursor-pointer items-center gap-2 px-4 py-3 text-sm text-neutral-600 select-none hover:bg-neutral-50'>
              <CircleCheck className='size-4 text-brand-600' />
              {tallied.length} {tallied.length === 1 ? 'line tallies' : 'lines tally'} across all documents
              <span className='ml-auto text-xs text-brand-700 group-open:hidden'>Show</span>
              <span className='ml-auto hidden text-xs text-brand-700 group-open:inline'>Hide</span>
            </summary>
            <LineTable rows={tallied} flagsFor={flagsFor} />
          </details>
        )}
      </section>
    </>
  );
};

const OrderHeading = async ({ params }) => {
  const { poNumber } = await params;
  return <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>PO {decodeURIComponent(poNumber)}</h1>;
};

const OrderTallyPage = ({ params }) => {
  return (
    <>
      <header className='mb-4'>
        <Link href='/admin/exception-reports' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Exception Reports
        </Link>
        <Suspense fallback={<h1 className='mt-1 h-9 w-40 animate-pulse rounded bg-neutral-100' />}>
          <OrderHeading params={params} />
        </Suspense>
      </header>
      <Suspense fallback={<div className='h-64 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <OrderTally params={params} />
      </Suspense>
    </>
  );
};

export default OrderTallyPage;
