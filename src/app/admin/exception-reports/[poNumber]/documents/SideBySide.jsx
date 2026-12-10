'use client';

import { currentFlowId } from '@/components/Clickstream';
import { ExternalLink, LoaderCircle, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const PAGE_WIDTH = 1000;
const RENDER_PIXELS = 1400;
const MAX_PAGES = 10;
const BAND_GAP = 3;
const TONES = {
  tallies: { band: 'fill-brand-500/10 stroke-brand-500/60', badge: 'fill-brand-600', chip: 'bg-brand-50 text-brand-800 ring-brand-300', label: 'Tallies' },
  info: { band: 'fill-amber-400/15 stroke-amber-500', badge: 'fill-amber-500', chip: 'bg-amber-50 text-amber-900 ring-amber-300', label: 'For information' },
  blocking: { band: 'fill-red-500/10 stroke-red-500', badge: 'fill-red-600', chip: 'bg-red-50 text-red-800 ring-red-300', label: 'Blocking exception' },
  unmatched: { band: 'fill-red-500/10 stroke-red-500 [stroke-dasharray:8_6]', badge: 'fill-red-600', chip: 'bg-red-50 text-red-800 ring-red-300', label: 'Not on the PO' }
};
const rendered = new Map();

/** Draws a stored PDF or image in the browser, once per upload */
const renderPages = (uploadId) => {
  if (!rendered.has(uploadId)) {
    const pages = (async () => {
      const flowId = currentFlowId();
      const response = await fetch(`/api/reports/uploads/${uploadId}/file?format=json`, { headers: flowId ? { 'x-flow-id': flowId } : {} });
      const link = response.ok ? await response.json() : null;
      if (!link?.url) throw new Error('No link');

      const blob = await (await fetch(link.url)).blob();
      if (!link.contentType.includes('pdf')) {
        const image = URL.createObjectURL(blob);
        const size = await new Promise((resolve, reject) => {
          const element = new Image();
          element.onload = () => resolve({ width: element.naturalWidth, height: element.naturalHeight });
          element.onerror = reject;
          element.src = image;
        });
        return [{ image, height: PAGE_WIDTH * (size.height / size.width) }];
      }

      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerPort ??= new Worker(new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), { type: 'module' });
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
      const drawn = [];
      for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number++) {
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: RENDER_PIXELS / page.getViewport({ scale: 1 }).width });
        const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
        await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
        drawn.push({ image: canvas.toDataURL('image/jpeg', 0.85), height: PAGE_WIDTH * (viewport.height / viewport.width) });
      }
      return drawn;
    })();
    rendered.set(uploadId, pages);
    pages.catch(() => rendered.delete(uploadId));
  }

  return rendered.get(uploadId);
};

const bandsOn = (lines, page, height) => {
  const bands = lines
    .filter((line) => line.band?.page === page)
    .map((line) => ({ line, top: line.band.top * height, bottom: line.band.bottom * height }))
    .sort((a, b) => a.top - b.top);
  const sizes = bands.map((band) => band.bottom - band.top).sort((a, b) => a - b);
  const tallest = sizes.length ? sizes[Math.floor(sizes.length / 2)] * 1.4 : Infinity;
  bands.forEach((band, index) => {
    band.bottom = Math.min(band.bottom, band.top + tallest);
    const next = bands[index + 1];
    if (next && band.bottom > next.top) band.bottom = next.top = (band.bottom + next.top) / 2;
  });
  return bands.map((band) => ({ ...band, top: band.top + BAND_GAP, bottom: band.bottom - BAND_GAP }));
};

const isDrawable = (document) => Boolean(document.upload && /pdf|image/.test(document.upload.contentType));

/** One document, with each line's item number drawn where Textract found it */
const Pane = ({ document, selected, onSelect }) => {
  const scroller = useRef(null);
  const [pages, setPages] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const drawable = isDrawable(document);

  useEffect(() => {
    if (!drawable) return;

    let current = true;
    setPages(null);
    setFailed(false);
    renderPages(document.upload.id)
      .then((drawn) => current && setPages(drawn))
      .catch(() => current && setFailed(true));
    return () => (current = false);
  }, [document.upload?.id, drawable, attempt]);

  // Brings the chosen item into view when it was picked somewhere else
  useEffect(() => {
    if (!selected || selected.from === document.kind || !scroller.current) return;

    const target = scroller.current.querySelector(`[data-item="${selected.item}"]`);
    if (!target) return;

    const box = scroller.current.getBoundingClientRect();
    const top = target.getBoundingClientRect().top - box.top + scroller.current.scrollTop - box.height / 3;
    scroller.current.scrollTo({ top, behavior: 'smooth' });
  }, [selected, document.kind, pages]);

  const pick = (item) => item != null && onSelect({ item, from: document.kind });
  const active = (item) => item != null && selected?.item === item;

  return (
    <div ref={scroller} className='h-[70vh] overflow-auto bg-neutral-100 p-3'>
      {drawable && !pages && (
        <div className='flex h-full items-center justify-center text-sm text-neutral-500'>
          {failed
            ? (
              <span className='flex flex-col items-center gap-3 text-center'>
                The document couldn't be shown. Try again, or open the file instead.
                <button
                  type='button'
                  data-track='exception-reports.documents-retry'
                  onClick={() => setAttempt((count) => count + 1)}
                  className='inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50'>
                  <RotateCw className='size-3.5' />
                  Try again
                </button>
              </span>
            )
            : (
              <span className='flex items-center gap-2'>
                <LoaderCircle className='size-4 animate-spin' />
                Drawing the pages...
              </span>
            )}
        </div>
      )}
      {drawable
        && pages?.map((page, index) => (
          <svg key={index} viewBox={`0 0 ${PAGE_WIDTH} ${page.height}`} className='mb-3 w-full rounded bg-white shadow-sm' role='img' aria-label={`${document.label}, page ${index + 1}`}>
            <image href={page.image} width={PAGE_WIDTH} height={page.height} preserveAspectRatio='none' />
            {bandsOn(document.lines, index + 1, page.height).map(({ line, top, bottom }) => {
              const height = bottom - top;
              const radius = Math.max(8, Math.min(15, height / 2 - 2));
              const tone = TONES[line.tone];
              return (
                <g key={line.lineNo} data-item={line.item ?? undefined} onClick={() => pick(line.item)} className={line.item == null ? '' : 'cursor-pointer'}>
                  <title>{`${line.item == null ? 'Not on the PO' : `Item ${line.item}`}: ${tone.label}`}</title>
                  <rect x='8' y={top} width={PAGE_WIDTH - 16} height={height} rx='5' strokeWidth={active(line.item) ? 3.5 : 1.25} className={tone.band} />
                  <circle cx='26' cy={top + height / 2} r={radius} className={tone.badge} />
                  <text x='26' y={top + height / 2} dy='0.35em' textAnchor='middle' fontSize={radius * 1.1} className='fill-white font-semibold'>
                    {line.item ?? '?'}
                  </text>
                </g>
              );
            })}
          </svg>
        ))}
      {!drawable && (
        <table className='w-full overflow-hidden rounded-lg bg-white text-sm shadow-sm'>
          <thead className='border-b border-neutral-200 text-left text-xs text-neutral-500'>
            <tr>
              <th className='px-3 py-2 font-medium'>Item</th>
              <th className='px-3 py-2 font-medium'>Line</th>
              <th className='px-3 py-2 text-right font-medium'>Quantity</th>
              <th className='px-3 py-2 text-right font-medium'>Unit price</th>
            </tr>
          </thead>
          <tbody className='divide-y divide-neutral-100'>
            {document.lines.map((line) => (
              <tr
                key={line.lineNo}
                data-item={line.item ?? undefined}
                onClick={() => pick(line.item)}
                className={`${line.item == null ? '' : 'cursor-pointer hover:bg-neutral-50'} ${active(line.item) ? 'bg-brand-50' : ''}`}>
                <td className='px-3 py-2'>
                  <span className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold ring-1 ${TONES[line.tone].chip}`}>{line.item ?? '?'}</span>
                </td>
                <td className='px-3 py-2'>
                  <span className='block font-medium text-neutral-900'>{line.name}</span>
                  <span className='block text-xs text-neutral-500'>{line.spec}</span>
                </td>
                <td className='px-3 py-2 text-right whitespace-nowrap tabular-nums'>{line.quantity ?? '-'}</td>
                <td className='px-3 py-2 text-right whitespace-nowrap tabular-nums'>{line.price ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

const SideBySide = ({ documents, initialItem }) => {
  const kinds = documents.map((document) => document.kind);
  const [shown, setShown] = useState([kinds[0], kinds[1] ?? kinds[0]]);
  const [selected, setSelected] = useState(initialItem ? { item: initialItem, from: null } : null);
  const items = [...new Map(documents.flatMap((document) => document.lines.filter((line) => line.item != null).map((line) => [line.item, line]))).values()].sort((a, b) => a.item - b.item);
  const worst = (item) => {
    const tones = documents.flatMap((document) => document.lines.filter((line) => line.item === item).map((line) => line.tone));
    return ['blocking', 'info', 'tallies'].find((tone) => tones.includes(tone)) ?? 'tallies';
  };

  if (!documents.length) return <p className='rounded-xl border border-dashed border-neutral-300 bg-white p-6 text-center text-sm text-neutral-500'>No documents have been saved for this order yet.</p>;

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm'>
        <span className='text-neutral-600'>The same number marks the same item on each document. Pick one to line both up.</span>
        <span className='flex flex-wrap gap-1.5'>
          {items.map((line) => (
            <button
              key={line.item}
              type='button'
              data-track='exception-reports.documents-item'
              title={line.name}
              onClick={() => setSelected({ item: line.item, from: null })}
              className={`size-7 cursor-pointer rounded-full text-xs font-semibold ring-1 ${TONES[worst(line.item)].chip} ${selected?.item === line.item ? 'ring-2' : ''}`}>
              {line.item}
            </button>
          ))}
        </span>
        <span className='flex flex-wrap gap-x-3 gap-y-1 text-xs text-neutral-500 lg:ml-auto'>
          {['tallies', 'info', 'blocking'].map((tone) => (
            <span key={tone} className='flex items-center gap-1.5'>
              <span className={`size-2.5 rounded-full ring-1 ${TONES[tone].chip}`} />
              {TONES[tone].label}
            </span>
          ))}
        </span>
      </div>

      <div className='grid gap-4 lg:grid-cols-2'>
        {shown.map((kind, side) => {
          const document = documents.find((candidate) => candidate.kind === kind);
          return (
            <section key={side} className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
              <div className='flex flex-wrap items-center gap-2 border-b border-neutral-200 px-3 py-2'>
                <div role='tablist' aria-label={side ? 'Right document' : 'Left document'} className='flex gap-1 rounded-lg bg-neutral-100 p-0.5'>
                  {documents.map((option) => (
                    <button
                      key={option.kind}
                      type='button'
                      role='tab'
                      aria-selected={option.kind === kind}
                      data-track='exception-reports.documents-pick'
                      onClick={() => setShown((current) => current.map((value, index) => (index === side ? option.kind : value)))}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium ${option.kind === kind ? 'bg-white text-neutral-900 shadow-sm' : 'text-neutral-600 hover:text-neutral-900'}`}>
                      {option.label}
                    </button>
                  ))}
                </div>
                {document.upload && (
                  <a
                    href={`/api/reports/uploads/${document.upload.id}/file`}
                    target='_blank'
                    rel='noopener noreferrer'
                    data-track='exception-reports.documents-open'
                    title={document.fileName}
                    className='ml-auto inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-700 hover:underline'>
                    Open the file
                    <ExternalLink className='size-3' />
                  </a>
                )}
              </div>
              <Pane document={document} selected={selected} onSelect={setSelected} />
            </section>
          );
        })}
      </div>
    </div>
  );
};

export default SideBySide;
