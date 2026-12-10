import { getUser, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import SideBySide from './SideBySide';

export const metadata = { title: 'Documents side by side' };

const PO_NUMBER = /^[\w-]{1,40}$/;
const LABELS = { REORDER: 'Re-order report', PO: 'Purchase order', SC: 'Sales Contract' };
const number = (value) => (value == null ? null : Number(value));

/** Where a line sits on its page, from the Textract boxes of its values */
const bandOf = (fields, lineNo) => {
  const boxes = (fields ?? []).filter((field) => field.line === lineNo && field.polygon?.length);
  if (!boxes.length) return null;

  const ys = boxes.flatMap((field) => field.polygon.map((point) => point.Y));
  return { page: boxes[0].page ?? 1, top: Math.min(...ys), bottom: Math.max(...ys) };
};

const Documents = async ({ params, searchParams }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'reports.read');

  const { poNumber } = await params;
  const po = decodeURIComponent(poNumber);
  if (!PO_NUMBER.test(po)) notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [order] = await sql`SELECT id FROM reports.orders WHERE po_number = ${po}`;
  if (!order) notFound();

  const documents = await sql`SELECT DISTINCT ON (kind) id, kind::text AS kind, file_name FROM reports.documents WHERE order_id = ${order.id} AND superseded_at IS NULL ORDER BY kind, revision DESC`;
  const ids = documents.map((document) => document.id);
  const [lines, uploads, exceptions] = ids.length
    ? await Promise.all([
      sql`SELECT id, document_id, line_no, matched_line_id, stock_code, grade, gsm, width_mm, length_mm, quantity, unit, unit_price, currency FROM reports.document_lines WHERE document_id = ANY(${ids}::uuid[]) ORDER BY line_no`,
      sql`SELECT id, document_id, file_name, content_type, reading->'fields' AS fields FROM reports.uploads WHERE document_id = ANY(${ids}::uuid[])`,
      sql`SELECT severity::text AS severity, po_line_id, sc_line_id, reorder_line_id FROM reports.exceptions WHERE status = 'OPEN' AND check_id = (SELECT id FROM reports.checks WHERE order_id = ${order.id} ORDER BY ran_at DESC LIMIT 1)`
    ])
    : [[], [], []];

  // The same number marks one item on every document, taken from the PO line it was paired with
  const poDocument = documents.find((document) => document.kind === 'PO');
  const numberOf = new Map(lines.filter((line) => line.document_id === poDocument?.id).map((line) => [line.id, line.line_no]));
  const itemOf = (line) => numberOf.get(line.id) ?? numberOf.get(line.matched_line_id) ?? null;
  const toneOf = (item, line) => {
    const touched = exceptions.filter((exception) => [exception.po_line_id, exception.sc_line_id, exception.reorder_line_id].some((id) => id && (id === line.id || (item != null && lines.some((other) => other.id === id && itemOf(other) === item)))));
    return touched.some((exception) => exception.severity === 'BLOCKING') ? 'blocking' : touched.length ? 'info' : item == null ? 'unmatched' : 'tallies';
  };

  const shown = ['PO', 'SC', 'REORDER']
    .map((kind) => documents.find((document) => document.kind === kind))
    .filter(Boolean)
    .map((document) => {
      const upload = uploads.find((candidate) => candidate.document_id === document.id);
      return {
        kind: document.kind,
        label: LABELS[document.kind],
        fileName: upload?.file_name ?? document.file_name,
        upload: upload && { id: upload.id, contentType: upload.content_type },
        lines: lines
          .filter((line) => line.document_id === document.id)
          .map((line) => {
            const item = itemOf(line);
            return {
              lineNo: line.line_no,
              item,
              tone: toneOf(item, line),
              name: line.stock_code ?? line.grade,
              spec: [line.gsm && `${number(line.gsm)} GSM`, line.width_mm && line.length_mm && `${number(line.width_mm)} x ${number(line.length_mm)} mm`].filter(Boolean).join(' · '),
              quantity: line.quantity == null ? null : `${number(line.quantity)} ${line.unit ?? ''}`.trim(),
              price: line.unit_price == null ? null : `${line.currency ?? ''} ${number(line.unit_price).toFixed(2)}`.trim(),
              band: bandOf(upload?.fields, line.line_no)
            };
          })
      };
    });
  const item = Number((await searchParams).item);

  return <SideBySide documents={shown} initialItem={Number.isInteger(item) && item > 0 ? item : null} />;
};

const Heading = async ({ params }) => {
  const { poNumber } = await params;
  const po = decodeURIComponent(poNumber);
  return (
    <header className='mb-4'>
      <Link href={`/admin/exception-reports/${encodeURIComponent(po)}`} className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
        <ArrowLeft className='size-4' />
        {`PO ${po}`}
      </Link>
      <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Documents side by side</h1>
    </header>
  );
};

const DocumentsPage = ({ params, searchParams }) => (
  <>
    <Suspense fallback={<div className='mb-4 h-16 animate-pulse rounded bg-neutral-100' />}>
      <Heading params={params} />
    </Suspense>
    <Suspense fallback={<div className='h-[70vh] animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
      <Documents params={params} searchParams={searchParams} />
    </Suspense>
  </>
);

export default DocumentsPage;
