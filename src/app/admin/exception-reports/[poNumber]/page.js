import { pair, PO_SC_MATCHERS, REORDER_PO_MATCHERS } from '@/app/admin/exception-reports/modules/engine';
import { Badge } from '@/components/DataTable';
import { actionLabel, ActorName, formatDuration, OutcomeBadge, timeFormat } from '@/components/Observatory';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ArrowLeft, CircleAlert, CircleCheck, Columns2, ExternalLink, FileSpreadsheet, FileText, Info, Mail, ScanLine, Upload } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import OrderStatus from '../OrderStatus';
import { CorrectValue, ExceptionActions, SendToErpButton, SupplierEmailButton } from './OrderActions';
import TallySection from './TallySection';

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
const DOCUMENT_NAMES = { REORDER: 're-order report', PO: 'PO', SC: 'Sales Contract' };
const VALUE_LABELS = { quantity: 'quantity', unit_price: 'unit price' };
const DOCUMENTS = [
  { kind: 'REORDER', label: 'Re-order report', icon: FileSpreadsheet },
  { kind: 'PO', label: 'Purchase order', icon: FileText },
  { kind: 'SC', label: 'Sales Contract', icon: Mail }
];

const number = (value) => (value == null ? null : Number(value));
const quantity = (line) => (line?.quantity == null ? null : `${number(line.quantity).toLocaleString('en-SG')} ${line.unit ?? ''}`.trim());
const price = (line) => (line?.unit_price == null ? null : `${line.currency ?? ''} ${number(line.unit_price).toLocaleString('en-SG', { minimumFractionDigits: 2 })}`.trim());
const size = (line) => (line.width_mm && line.length_mm ? `${number(line.width_mm)} x ${number(line.length_mm)} mm` : null);
const joinNames = (names) => (names.length <= 1 ? (names[0] ?? 'documents') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Lays the three documents' lines side by side using the check's pairings when available */
const pairLines = (lines, checked) => {
  const poLines = lines.filter((line) => line.kind === 'PO');
  const reorder = lines.filter((line) => line.kind === 'REORDER');
  const sc = lines.filter((line) => line.kind === 'SC');

  const scPairs = pair(poLines, sc, [(po, candidate) => candidate.matched_line_id === po.id, ...(checked ? [] : PO_SC_MATCHERS)]);
  const reorderSaved = reorder.some((line) => line.matched_line_id);
  const reorderPairs = pair(reorder, poLines, [(line, po) => line.matched_line_id === po.id, ...(checked && reorderSaved ? [] : REORDER_PO_MATCHERS)]);
  const scByPo = new Map(scPairs.pairs.map(([po, match]) => [po.id, match]));
  const reorderByPo = new Map(reorderPairs.pairs.filter(([, po]) => po).map(([line, po]) => [po.id, line]));

  const rows = poLines.map((po) => ({ key: po.id, po, reorder: reorderByPo.get(po.id) ?? null, sc: scByPo.get(po.id) ?? null }));
  const leftoverReorder = reorderPairs.pairs.filter(([, po]) => !po).map(([line]) => ({ key: line.id, po: null, reorder: line, sc: null }));
  const leftoverSc = scPairs.unmatched.map((line) => ({ key: line.id, po: null, reorder: null, sc: line }));
  return [...rows, ...leftoverReorder, ...leftoverSc];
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

const ExceptionCard = ({ exception, canApprove, canReview, values = [], documentsHref }) => {
  const blocking = exception.severity === 'BLOCKING';
  const Icon = blocking ? CircleAlert : Info;
  return (
    <li className={`rounded-xl border p-4 ${blocking ? 'border-red-200 bg-red-50/60' : 'border-amber-200 bg-amber-50/50'}`}>
      <div className='flex flex-wrap items-center gap-2'>
        <Icon className={`size-4 shrink-0 ${blocking ? 'text-red-600' : 'text-amber-600'}`} />
        <span className='font-medium text-neutral-900'>{EXCEPTION_LABELS[exception.type] ?? exception.type}</span>
        <Badge tone={blocking ? 'danger' : 'warning'}>{blocking ? 'Blocking' : 'Information'}</Badge>
        {exception.status !== 'OPEN' && <Badge tone='brand'>{exception.status === 'ACCEPTED' ? 'Accepted' : 'Resolved'}</Badge>}
        <span className='ml-auto flex items-center gap-3'>
          {exception.stock_code && <code className='font-mono text-xs text-neutral-500'>{exception.stock_code}</code>}
          {documentsHref && (
            <Link href={documentsHref} data-track='exception-reports.show-on-documents' className='inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-700 hover:underline'>
              <Columns2 className='size-3.5' />
              Show on the documents
            </Link>
          )}
        </span>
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
      {values.some((value) => value.doubt || value.corrected) && (
        <ul className='mt-3 space-y-2'>
          {values.filter((value) => value.doubt || value.corrected).map((value) => (
            <li key={`${value.lineId}:${value.field}`} className='rounded-lg bg-white/70 px-3 py-2 text-sm ring-1 ring-neutral-200'>
              <p className='flex flex-wrap items-center gap-x-2 gap-y-1 text-neutral-700'>
                <ScanLine className='size-4 shrink-0 text-neutral-400' />
                {value.corrected
                  ? `The ${DOCUMENT_NAMES[value.kind]} ${VALUE_LABELS[value.field]} was set to ${value.corrected.to} by ${value.corrected.by ?? 'a reviewer'}.`
                  : value.doubt.read
                  ? `The ${DOCUMENT_NAMES[value.kind]} ${VALUE_LABELS[value.field]} was hard to read: Textract read "${value.doubt.read}" (${Math.round(value.doubt.confidence)}% sure).`
                  : `The ${DOCUMENT_NAMES[value.kind]} ${VALUE_LABELS[value.field]} couldn't be read.`}
                {value.uploadId && (
                  <a
                    href={`/api/reports/uploads/${value.uploadId}/file`}
                    target='_blank'
                    rel='noopener noreferrer'
                    data-track='exception-reports.view-source'
                    className='inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-700 hover:underline'>
                    View the document
                    <ExternalLink className='size-3' />
                  </a>
                )}
              </p>
              {canReview && (
                <div className='mt-2'>
                  <CorrectValue
                    lineId={value.lineId}
                    field={value.field}
                    label={`${DOCUMENT_NAMES[value.kind]} ${VALUE_LABELS[value.field]}`}
                    read={value.corrected ? value.current : (value.doubt.number ?? '')}
                    prompt={!value.corrected} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canReview && values.some((value) => !value.doubt && !value.corrected) && (
        <div className='mt-2 flex flex-wrap items-center gap-1 text-xs text-neutral-500'>
          Read wrongly?
          {values.filter((value) => !value.doubt && !value.corrected).map((value) => (
            <CorrectValue
              key={`${value.lineId}:${value.field}`}
              lineId={value.lineId}
              field={value.field}
              label={`${DOCUMENT_NAMES[value.kind]} ${VALUE_LABELS[value.field]}`}
              read={value.current} />
          ))}
        </div>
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

const LineTable = ({ rows, flagsFor, hasPo = true }) => (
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
                <span className='flex items-center gap-2 font-medium text-neutral-900'>
                  {row.po && <span className='inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-[11px] font-semibold text-neutral-600'>{row.po.line_no}</span>}
                  {line.stock_code ?? line.grade ?? line.description}
                </span>
                <span className='block text-xs text-neutral-500'>{[line.grade, line.gsm && `${number(line.gsm)} GSM`, size(line)].filter(Boolean).join(' · ')}</span>
                {!row.po && hasPo && <span className='mt-1 block text-xs font-medium text-red-700'>Not on the PO</span>}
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
    SELECT o.*, creator.name AS creator_name, c.id AS check_id, c.ran_at, c.run_by, c.reorder_document_id, c.po_document_id, c.sc_document_id, runner.name AS runner_name FROM reports.orders o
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

  const [readings, corrections] = documents.length
    ? await Promise.all([
      sql`SELECT id, document_id, reading->'fields' AS fields FROM reports.uploads WHERE document_id = ANY(${documents.map((document) => document.id)}::uuid[])`,
      sql`
        SELECT a.resource_id AS line_id, a.diff, u.name FROM observatory.audit_logs a LEFT JOIN auth.users u ON u.id = a.user_id
        WHERE a.action = 'LINE_CORRECTED' AND a.resource_table = 'reports.document_lines' AND a.resource_id = ANY(${lines.map((line) => line.id)}::uuid[])
        ORDER BY a.timestamp DESC
      `
    ])
    : [[], []];

  // Values Textract was unsure of are assumed right, and only raised where they cause an exception
  const lineById = new Map(lines.map((line) => [line.id, line]));
  const uploadOf = new Map(readings.map((upload) => [upload.document_id, upload]));
  const doubtOf = (line, field) => {
    const read = uploadOf.get(line.document_id)?.fields?.find((candidate) => candidate.id === `line-${line.line_no}-${field === 'unit_price' ? 'price' : 'quantity'}`);
    if (read && read.route !== 'accept') return { read: read.read, confidence: read.confidence, number: read.value == null ? null : String(read.value) };

    return line[field] == null ? { read: null, confidence: 0, number: null } : null;
  };
  const correctionOf = (lineId, field) => {
    const found = corrections.find((correction) => correction.line_id === lineId && correction.diff?.[field]);
    return found ? { to: found.diff[field].to, by: found.name } : null;
  };
  const valuesFor = (exception) =>
    ['quantity', 'unit_price'].includes(exception.field)
      ? [['PO', exception.po_line_id], ['SC', exception.sc_line_id]]
        .map(([kind, lineId]) => [kind, lineById.get(lineId)])
        .filter(([, line]) => line && uploadOf.get(line.document_id)?.fields?.length)
        .map(([kind, line]) => ({
          kind,
          lineId: line.id,
          field: exception.field,
          current: line[exception.field] == null ? '' : String(Number(line[exception.field])),
          uploadId: uploadOf.get(line.document_id).id,
          doubt: doubtOf(line, exception.field),
          corrected: correctionOf(line.id, exception.field)
        }))
      : [];
  const arithmetic = readings.flatMap((upload) => {
    const kind = documents.find((document) => document.id === upload.document_id)?.kind;
    return (upload.fields ?? []).filter((field) => field.key === 'amount' && field.reason).map((field) =>
      `The ${DOCUMENT_NAMES[kind] ?? 'document'} ${field.label.replace(/^Line/, 'line').replace(/^Contract total/, 'total')} reads ${field.read}. ${field.reason}.`
    );
  });
  const assumed = lines.reduce((count, line) => count + ['quantity', 'unit_price'].filter((field) => doubtOf(line, field)?.read && !correctionOf(line.id, field)).length, 0);

  const documentsPage = `/admin/exception-reports/${encodeURIComponent(order.po_number)}/documents`;
  const itemHref = (exception) => {
    const poLine = lineById.get(exception.po_line_id);
    return poLine ? `${documentsPage}?item=${poLine.line_no}` : null;
  };

  const checked = Boolean(order.check_id);
  const byKind = Object.fromEntries(documents.map((document) => [document.kind, document]));
  const hasPo = Boolean(byKind.PO);
  const rows = pairLines(lines, checked);
  const lineExceptions = exceptions.filter((exception) => exception.type !== 'VARIATION_CLAUSE');
  const open = exceptions.filter((exception) => exception.status === 'OPEN');
  const blocking = open.filter((exception) => exception.severity === 'BLOCKING').length;

  const flagsFor = (row) => {
    if (!checked) return {};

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
  const flagged = checked ? rows.filter((row) => Object.keys(flagsFor(row)).length || !row.po) : [];
  const tallied = checked ? rows.filter((row) => !flagged.includes(row)) : [];
  const comparedDocs = checked ? [...(order.reorder_document_id ? ['re-order report'] : []), 'PO', 'Sales Contract'] : [];
  const comparedScope = comparedDocs.length === 3 ? `across the ${joinNames(comparedDocs)}` : `between the ${joinNames(comparedDocs)}`;
  const uploadedDocs = DOCUMENTS.filter(({ kind }) => byKind[kind]).map(({ kind }) => (kind === 'PO' ? 'PO' : kind === 'SC' ? 'Sales Contract' : 're-order report'));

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
                  : `The ${joinNames(comparedDocs)} tally`}
              </p>
              <p className='mt-0.5 text-neutral-600'>
                {open.length - blocking > 0 && `${open.length - blocking} for information. `}
                {assumed > 0 && `${assumed} ${assumed === 1 ? 'value' : 'values'} Textract was unsure of ${assumed === 1 ? 'was' : 'were'} taken as read; any that change the result are shown on their exception. `}
                Checked {timeFormat.format(order.ran_at)} by <ActorName name={order.runner_name} id={order.run_by} />.
              </p>
              {arithmetic.length > 0 && (
                <ul className='mt-2 space-y-0.5 text-amber-800'>
                  {arithmetic.map((note) => <li key={note}>{note}</li>)}
                </ul>
              )}
            </div>
          </div>
        )
        : <div className='mb-6 rounded-xl border border-dashed border-neutral-300 bg-white p-4 text-sm text-neutral-500'>Not checked yet. The check runs once the Sales Contract arrives.</div>}

      {(documents.length > 0 || canReview || (canApprove && order.status === 'CLEARED')) && (
        <div className='-mt-3 mb-6 flex flex-wrap justify-end gap-2'>
          {documents.length > 0 && (
            <Link
              href={documentsPage}
              data-track='exception-reports.documents-side-by-side'
              className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-50'>
              <Columns2 className='size-4' />
              View documents side by side
            </Link>
          )}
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

      {lineExceptions.length > 0 && (
        <section className='mb-6'>
          <h2 className='mb-3 text-sm font-semibold text-neutral-900'>Exceptions</h2>
          <ul className='space-y-3'>
            {lineExceptions.map((exception) => <ExceptionCard key={exception.id} exception={exception} canApprove={canApprove} canReview={canReview} values={valuesFor(exception)} documentsHref={itemHref(exception)} />)}
          </ul>
        </section>
      )}

      <TallySection
        empty={rows.length === 0}
        checked={checked}
        comparedScope={comparedScope}
        flaggedCount={flagged.length}
        flagged={flagged.length > 0 ? <LineTable rows={flagged} flagsFor={flagsFor} hasPo={hasPo} /> : null}
        unchecked={!checked && rows.length > 0
          ? (
            <div>
              <p className='border-b border-neutral-100 px-4 py-2.5 text-xs text-neutral-500'>
                {`${rows.length} ${rows.length === 1 ? 'line' : 'lines'} read from the ${joinNames(uploadedDocs)} — not checked yet`}
              </p>
              <LineTable rows={rows} flagsFor={flagsFor} hasPo={hasPo} />
            </div>
          )
          : null}
        tallied={tallied.length > 0
          ? (
            <details open={flagged.length === 0} className='group border-t border-neutral-200 first:border-t-0'>
              <summary className='flex cursor-pointer items-center gap-2 px-4 py-3 text-sm text-neutral-600 select-none hover:bg-neutral-50'>
                <CircleCheck className='size-4 text-brand-600' />
                {`${tallied.length} ${tallied.length === 1 ? 'line tallies' : 'lines tally'} ${comparedScope}`}
                <span className='ml-auto text-xs text-brand-700 group-open:hidden'>Show</span>
                <span className='ml-auto hidden text-xs text-brand-700 group-open:inline'>Hide</span>
              </summary>
              <LineTable rows={tallied} flagsFor={flagsFor} hasPo={hasPo} />
            </details>
          )
          : null} />

      <Suspense fallback={<div className='mt-6 h-40 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <OrderHistory orderId={order.id} canAudit={hasPermission(user, 'observatory.audit_logs')} />
      </Suspense>
    </>
  );
};

/** Extra detail for some audit events */
const eventDetail = ({ action, diff }) =>
  ({
    DOCUMENT_UPLOADED: diff?.file_name?.to,
    DOCUMENT_READ: diff?.pages?.to != null && `${diff.pages.to} ${diff.pages.to === 1 ? 'page' : 'pages'}, ${diff.lines?.to ?? 0} lines`,
    ORDER_DOCUMENTS_SAVED: diff?.documents?.to && `${diff.documents.to}${diff.status?.to ? `, now ${diff.status.to.replaceAll('_', ' ').toLowerCase()}` : ''}`,
    CHECK_RUN: diff && `${diff.blocking?.to ?? 0} blocking, ${diff.info?.to ?? 0} for information`,
    EXCEPTION_ACCEPTED: diff?.resolution_note?.to
  })[action] || null;

/** Past checks and the order's audit trail */
const OrderHistory = async ({ orderId, canAudit }) => {
  const sql = neon(process.env.DATABASE_URL);
  const [checks, events, [timing]] = await Promise.all([
    sql`SELECT c.id, c.ran_at, c.blocking_count, c.info_count, c.run_by, u.name AS runner_name FROM reports.checks c LEFT JOIN auth.users u ON u.id = c.run_by WHERE c.order_id = ${orderId} ORDER BY c.ran_at DESC`,
    sql`
      SELECT a.id, a.flow_id, a.timestamp, a.action, a.outcome, a.user_id, a.diff, u.name AS user_name FROM observatory.audit_logs a LEFT JOIN auth.users u ON u.id = a.user_id
      WHERE (a.resource_table = 'reports.orders' AND a.resource_id = ${orderId})
        OR (a.resource_table = 'reports.exceptions' AND a.resource_id IN (SELECT id FROM reports.exceptions WHERE order_id = ${orderId}))
        OR (a.resource_table = 'reports.uploads' AND a.resource_id IN (SELECT up.id FROM reports.uploads up JOIN reports.documents d ON d.id = up.document_id WHERE d.order_id = ${orderId}))
      ORDER BY a.timestamp DESC LIMIT 40
    `,
    sql`SELECT COALESCE((SELECT min(up.uploaded_at) FROM reports.uploads up JOIN reports.documents d ON d.id = up.document_id WHERE d.order_id = ${orderId}), (SELECT min(uploaded_at) FROM reports.documents WHERE order_id = ${orderId})) AS first_upload, (SELECT min(ran_at) FROM reports.checks WHERE order_id = ${orderId}) AS first_check`
  ]);

  const stats = [
    ['Checks run', checks.length],
    ['First checked', timing.first_check ? `${formatDuration(timing.first_upload, timing.first_check)} after the first upload` : 'Waiting for the Sales Contract'],
    ['Latest check', checks[0] ? timeFormat.format(checks[0].ran_at) : '-']
  ];
  return (
    <section className='mt-6 overflow-hidden rounded-xl border border-neutral-200 bg-white'>
      <h2 className='border-b border-neutral-200 px-4 py-3 text-sm font-semibold text-neutral-900'>History</h2>
      <dl className='grid border-b border-neutral-200 sm:grid-cols-3'>
        {stats.map(([label, value]) => (
          <div key={label} className='border-neutral-200 px-4 py-3 not-last:border-b sm:not-last:border-r sm:not-last:border-b-0'>
            <dt className='text-xs text-neutral-500'>{label}</dt>
            <dd className='mt-0.5 text-sm font-medium text-neutral-900'>{value}</dd>
          </div>
        ))}
      </dl>
      <div className='grid lg:grid-cols-2'>
        <div className='border-b border-neutral-200 p-4 lg:border-r lg:border-b-0'>
          <h3 className='mb-2 text-xs font-medium tracking-wide text-neutral-500 uppercase'>Checks</h3>
          {checks.length === 0 && <p className='text-sm text-neutral-500'>No checks yet. The check runs once both the PO and the Sales Contract are in.</p>}
          <ol className='space-y-2'>
            {checks.map((check, index) => (
              <li key={check.id} className='flex items-start justify-between gap-3 text-sm'>
                <span>
                  <span className='block text-neutral-900'>{index === 0 ? 'Latest check' : `Check ${checks.length - index}`}</span>
                  <span className='block text-xs text-neutral-500'>
                    {timeFormat.format(check.ran_at)} by <ActorName name={check.runner_name} id={check.run_by} />
                  </span>
                </span>
                <span className='flex shrink-0 gap-1'>
                  {check.blocking_count > 0 && <Badge tone='danger'>{`${check.blocking_count} blocking`}</Badge>}
                  {check.info_count > 0 && <Badge tone='warning'>{`${check.info_count} info`}</Badge>}
                  {!check.blocking_count && !check.info_count && <Badge tone='brand'>Tallied</Badge>}
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className='p-4'>
          <h3 className='mb-2 text-xs font-medium tracking-wide text-neutral-500 uppercase'>Activity</h3>
          {events.length === 0 && <p className='text-sm text-neutral-500'>No activity recorded for this order.</p>}
          <ol className='space-y-2'>
            {events.map((event) => {
              const detail = eventDetail(event);
              return (
                <li key={event.id} className='text-sm'>
                  <span className='flex items-center gap-2'>
                    {canAudit
                      ? (
                        <Link href={`/admin/audit-logs/flows/${event.flow_id}`} className='cursor-pointer text-neutral-900 hover:text-brand-700 hover:underline'>
                          {actionLabel(event.action)}
                        </Link>
                      )
                      : <span className='text-neutral-900'>{actionLabel(event.action)}</span>}
                    {event.outcome !== 'success' && <OutcomeBadge outcome={event.outcome} />}
                  </span>
                  <span className='block text-xs text-neutral-500'>
                    {timeFormat.format(event.timestamp)} · <ActorName name={event.user_name} id={event.user_id} />
                    {detail && <span className='text-neutral-400'>{` · ${detail}`}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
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
