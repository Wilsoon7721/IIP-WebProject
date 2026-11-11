'use client';

import { closeFlow, openFlow, settleFlow } from '@/components/Clickstream';
import { Badge } from '@/components/DataTable';
import { Button, INPUT } from '@/components/Dialog';
import { ArrowLeft, ArrowRight, Check, CircleAlert, CircleCheck, ExternalLink, FileSpreadsheet, FileText, LoaderCircle, Mail, Pencil, ScanLine, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { readDocuments } from './sampleReading';

const SLOTS = [
  { kind: 'REORDER', label: 'Re-order report', hint: 'Excel or CSV export from the stock system', icon: FileSpreadsheet },
  { kind: 'PO', label: 'Purchase order', hint: 'The PO as sent to the supplier', icon: FileText },
  { kind: 'SC', label: 'Sales Contract', hint: "The supplier's contract, or the email it came in", icon: Mail }
];
const EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'xlsx', 'xls', 'csv', 'eml', 'msg'];
const MAX_BYTES = 8 * 1024 * 1024;
const POLL_MS = 2500;
const PROGRESS = { UPLOADING: 'Uploading...', READING: 'Reading with Textract...', READ: 'Read', NOT_NEEDED: 'Stored', FAILED: 'Failed' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (response) => response?.json().catch(() => null) ?? null;

/** Stores 1 file and waits for Textract */
const storeAndRead = async (kind, file, flowId, onProgress) => {
  const headers = { 'x-flow-id': flowId };
  const body = new FormData();
  body.set('kind', kind);
  body.set('file', file);
  onProgress('UPLOADING');
  const stored = await fetch('/api/reports/uploads', { method: 'POST', headers, body }).catch(() => null);
  const upload = await json(stored);
  if (stored?.status === 503 && upload?.code === 'STORAGE_NOT_CONFIGURED') return { sample: true };
  if (!stored?.ok) return { error: upload?.error ?? "The file couldn't be uploaded. Please try again." };
  if (upload.readStatus === 'NOT_NEEDED') {
    onProgress('NOT_NEEDED');
    return { upload: { id: upload.id, status: 'NOT_NEEDED' } };
  }

  onProgress('READING');
  const started = await fetch(`/api/reports/uploads/${upload.id}/read`, { method: 'POST', headers }).catch(() => null);
  if (!started?.ok) return { error: (await json(started))?.error ?? "The document couldn't be sent for reading." };

  for (let attempt = 0; attempt < 48; attempt++) {
    await wait(POLL_MS);
    const job = await json(await fetch(`/api/reports/uploads/${upload.id}/read`, { headers }).catch(() => null));
    if (job?.status === 'READ') {
      onProgress('READ');
      return { upload: { id: upload.id, status: 'READ', pages: job.pages } };
    }
    if (job?.status === 'FAILED') return { error: job.error ?? "Textract couldn't read this document." };
  }
  return { error: 'Reading is taking longer than expected. Try again in a minute.' };
};
const STEPS = ['Add documents', 'Review what was read', 'Saved and checked'];
const FIELDS = [['grade', 'Grade'], ['gsm', 'Weight'], ['size', 'Size'], ['quantity', 'Quantity'], ['price', 'Unit price']];
const EMPTY = { REORDER: null, PO: null, SC: null };
const SOURCES = { spreadsheet: 'Read from spreadsheet', text: 'Text extracted directly', scan: 'Read from a scan' };
const HIGHLIGHTS = {
  accept: 'fill-brand-500/10 stroke-brand-500/50',
  confirm: 'fill-amber-400/30 stroke-amber-500',
  enter: 'fill-red-500/25 stroke-red-600',
  done: 'fill-brand-500/25 stroke-brand-600'
};
const NUMBER = /^\d[\d,]*(\.\d+)?$/;

const points = (polygon, page) => polygon.map(({ X, Y }) => `${X * page.width},${Y * page.height}`).join(' ');

/** Stands in for the rendered page image, which an img replaces once real scans are stored */
const ScanPage = ({ scan, viewBox, className, children }) => {
  const { page, skew, text, rules, smudges } = scan;
  return (
    <svg viewBox={viewBox ?? `0 0 ${page.width} ${page.height}`} className={className} role='img' aria-label='Scanned Sales Contract'>
      <rect x='-200' y='-200' width={page.width + 400} height={page.height + 400} fill='#e7e5df' />
      <g transform={`rotate(${skew} ${page.width / 2} ${page.height / 2})`} fontFamily='Courier New, monospace' fill='#33312c'>
        <rect x='18' y='18' width={page.width - 36} height={page.height - 36} fill='#f8f6f0' />
        {rules.map((y) => <line key={y} x1='70' x2='930' y1={y} y2={y} stroke='#55524a' strokeWidth='1.5' />)}
        {text.map(([x, y, content, size, weight]) => <text key={`${x}-${y}`} x={x} y={y} fontSize={size} fontWeight={weight}>{content}</text>)}
        {smudges.map((smudge) => <ellipse key={smudge.cx} {...smudge} fill='#4a463d' opacity='0.4' />)}
      </g>
      {children}
    </svg>
  );
};

const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const checkFile = (file) => {
  const extension = file.name.split('.').pop().toLowerCase();
  if (!EXTENSIONS.includes(extension)) return `.${extension} files can't be read. Use PDF, an image, Excel, CSV or a saved email.`;
  if (file.size > MAX_BYTES) return `This file is ${fileSize(file.size)}. The limit is 8 MB.`;

  return null;
};

const previewCheck = (readings) => {
  const of = (kind) => readings.find((reading) => reading.kind === kind && !reading.error)?.lines ?? [];
  const [reorder, po, sc] = [of('REORDER'), of('PO'), of('SC')];
  const differs = (other, field) => po.filter((line) => other.some((match) => match.standard.code === line.standard.code && match.standard[field] !== line.standard[field])).length;

  return { lines: po.length, blocking: sc.length ? differs(sc, 'quantity') + differs(sc, 'price') : 0, info: differs(reorder, 'quantity') };
};

const UploadForm = ({ revisionOf }) => {
  const [step, setStep] = useState('add');
  const [poNumber, setPoNumber] = useState(revisionOf ?? '');
  const [files, setFiles] = useState(EMPTY);
  const [slotErrors, setSlotErrors] = useState({});
  const [dragging, setDragging] = useState(null);
  const [readings, setReadings] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [answers, setAnswers] = useState({});
  const [activeField, setActiveField] = useState(null);
  const [progress, setProgress] = useState({});
  const [sampleOnly, setSampleOnly] = useState(false);
  const flow = useRef(null);

  useEffect(() => () => flow.current && closeFlow(flow.current), []);

  const pick = (kind, file) => {
    if (!file) return;

    const error = checkFile(file);
    setSlotErrors((current) => ({ ...current, [kind]: error }));
    setFiles((current) => ({ ...current, [kind]: error ? null : file }));
  };
  const remove = (kind) => {
    setFiles((current) => ({ ...current, [kind]: null }));
    setReadings((current) => current.filter((reading) => reading.kind !== kind));
  };

  const read = async () => {
    setStep('reading');
    setDrafts({});
    setAnswers({});
    setActiveField(null);
    setProgress({});
    flow.current ??= openFlow('reports.upload');
    const chosenFiles = Object.entries(files).filter(([, file]) => file);
    const [stored, samples] = await Promise.all([
      Promise.all(chosenFiles.map(([kind, file]) => storeAndRead(kind, file, flow.current, (state) => setProgress((current) => ({ ...current, [kind]: state }))))),
      readDocuments(files, poNumber.trim())
    ]);
    const outcomes = Object.fromEntries(chosenFiles.map(([kind], index) => [kind, stored[index]]));
    setSampleOnly(stored.some((outcome) => outcome.sample));
    setReadings(samples.map((reading) => (outcomes[reading.kind]?.error ? { kind: reading.kind, fileName: reading.fileName, error: outcomes[reading.kind].error } : { ...reading, upload: outcomes[reading.kind]?.upload })));
    setStep('review');
  };
  const save = () => {
    setStep('saving');
    settleFlow('succeeded');
    setTimeout(() => setStep('done'), 900);
  };
  const restart = () => {
    if (flow.current) closeFlow(flow.current);

    flow.current = null;
    setProgress({});
    setFiles(EMPTY);
    setReadings([]);
    setSlotErrors({});
    setPoNumber(revisionOf ?? '');
    setStep('add');
  };

  const chosen = Object.values(files).filter(Boolean).length;
  const readable = readings.filter((reading) => !reading.error);
  const detected = [...new Set(readable.map((reading) => reading.poNumber))];
  const target = poNumber.trim() || (detected.length === 1 ? detected[0] : '');
  const mismatched = readable.filter((reading) => target && reading.poNumber !== target);
  const unreadable = readings.filter((reading) => reading.error);
  const changes = readable.reduce((count, reading) => count + reading.lines.reduce((sum, { written, standard }) => sum + FIELDS.filter(([field]) => written[field] !== standard[field]).length, 0), 0);
  const hasSc = readable.some((reading) => reading.kind === 'SC');
  const scan = readable.find((reading) => reading.scan)?.scan;
  const flagged = scan?.fields.filter((field) => field.route !== 'accept') ?? [];
  const unchecked = flagged.filter((field) => !(field.id in answers)).length;
  const blocked = mismatched.length > 0 || unreadable.length > 0 || readable.length === 0 || !target || unchecked > 0;
  const stepIndex = { add: 0, reading: 0, review: 1, saving: 1, done: 2 }[step];
  const result = step === 'done' ? previewCheck(readings) : null;

  return (
    <div className='space-y-6'>
      <ol className='flex flex-wrap items-center gap-x-2 gap-y-1 text-sm'>
        {STEPS.map((label, index) => (
          <li key={label} className='flex items-center gap-2'>
            {index > 0 && <span className='h-px w-6 bg-neutral-300' />}
            <span
              className={`flex size-6 items-center justify-center rounded-full text-xs font-semibold ${
                index < stepIndex ? 'bg-brand-600 text-white' : index === stepIndex ? 'bg-brand-50 text-brand-700 ring-2 ring-brand-500' : 'bg-neutral-100 text-neutral-400'
              }`}>
              {index < stepIndex ? <Check className='size-3.5' /> : index + 1}
            </span>
            <span className={index === stepIndex ? 'font-medium text-neutral-900' : 'text-neutral-500'}>{label}</span>
          </li>
        ))}
      </ol>

      {(step === 'add' || step === 'reading') && (
        <section className='rounded-xl border border-neutral-200 bg-white'>
          <div className='border-b border-neutral-200 px-5 py-4'>
            {revisionOf
              ? (
                <p className='text-sm text-neutral-600'>
                  Uploading a new revision for <span className='font-semibold text-neutral-900'>PO {revisionOf}</span>. Only the documents you add are replaced; the rest are kept.
                </p>
              )
              : (
                <label className='block max-w-xs'>
                  <span className='mb-1 block text-sm font-medium text-neutral-800'>PO number</span>
                  <input value={poNumber} onChange={(event) => setPoNumber(event.target.value)} placeholder='e.g. 18889' maxLength={40} disabled={step === 'reading'} className={INPUT} />
                  <span className='mt-1 block text-xs text-neutral-500'>Optional. Leave it blank to take it from the documents.</span>
                </label>
              )}
          </div>

          <div className='grid gap-3 p-5 md:grid-cols-3'>
            {SLOTS.map(({ kind, label, hint, icon: Icon }) => {
              const file = files[kind];
              const error = slotErrors[kind];
              return (
                <div key={kind}>
                  <p className='mb-1.5 text-sm font-medium text-neutral-800'>{label}</p>
                  {file
                    ? (
                      <div className='flex h-36 flex-col justify-between rounded-xl border border-brand-200 bg-brand-50 p-4'>
                        <div className='flex items-start gap-2'>
                          <Icon className='mt-0.5 size-4 shrink-0 text-brand-700' />
                          <div className='min-w-0'>
                            <p className='truncate text-sm font-medium text-neutral-900' title={file.name}>{file.name}</p>
                            <p className='text-xs text-neutral-500'>{fileSize(file.size)}</p>
                            {progress[kind] && (
                              <p className='mt-1 flex items-center gap-1 text-xs font-medium text-brand-700'>
                                {['UPLOADING', 'READING'].includes(progress[kind]) && <LoaderCircle className='size-3 animate-spin' />}
                                {PROGRESS[progress[kind]]}
                              </p>
                            )}
                          </div>
                        </div>
                        <Button tone='ghost' data-track='exception-reports.upload-remove' disabled={step === 'reading'} className='self-start px-2 py-1 text-xs' onClick={() => remove(kind)}>
                          <X className='size-3.5' />
                          Remove
                        </Button>
                      </div>
                    )
                    : (
                      <label
                        data-track='exception-reports.upload-pick'
                        onDragOver={(event) => {
                          event.preventDefault();
                          setDragging(kind);
                        }}
                        onDragLeave={() => setDragging(null)}
                        onDrop={(event) => {
                          event.preventDefault();
                          setDragging(null);
                          pick(kind, event.dataTransfer.files[0]);
                        }}
                        className={`flex h-36 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 text-center transition-colors ${
                          dragging === kind ? 'border-brand-500 bg-brand-50' : error ? 'border-red-300 bg-red-50' : 'border-neutral-300 hover:border-brand-400 hover:bg-neutral-50'
                        }`}>
                        <Upload className={`size-5 ${error ? 'text-red-500' : 'text-neutral-400'}`} />
                        <span className='text-sm font-medium text-neutral-700'>Drop a file or browse</span>
                        <span className='text-xs text-neutral-500'>{hint}</span>
                        <input type='file' accept={EXTENSIONS.map((extension) => `.${extension}`).join(',')} className='sr-only' onChange={(event) => pick(kind, event.target.files[0])} />
                      </label>
                    )}
                  {error && <p className='mt-1.5 text-xs text-red-700'>{error}</p>}
                </div>
              );
            })}
          </div>

          <div className='flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 px-5 py-4'>
            <p className='text-xs text-neutral-500'>Add whichever documents you have. The check runs once the Sales Contract is in.</p>
            <Button data-track='exception-reports.upload-read' disabled={chosen === 0 || step === 'reading'} onClick={read}>
              {step === 'reading' ? <LoaderCircle className='size-4 animate-spin' /> : <ArrowRight className='size-4' />}
              {step === 'reading' ? `Reading ${chosen} ${chosen === 1 ? 'document' : 'documents'}...` : 'Read documents'}
            </Button>
          </div>
        </section>
      )}

      {(step === 'review' || step === 'saving') && (
        <>
          {(mismatched.length > 0 || unreadable.length > 0 || !target) && (
            <div className='flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm'>
              <CircleAlert className='mt-0.5 size-5 shrink-0 text-red-600' />
              <div>
                <p className='font-semibold text-red-800'>Fix these before saving</p>
                <ul className='mt-1 list-disc space-y-0.5 pl-4 text-neutral-700'>
                  {unreadable.map((reading) => <li key={reading.kind}>{`${reading.fileName}: ${reading.error}`}</li>)}
                  {mismatched.map((reading) => <li key={reading.kind}>{`${reading.fileName} is for PO ${reading.poNumber}, not PO ${target}.`}</li>)}
                  {!target && readable.length > 0 && <li>The documents name different PO numbers ({detected.join(', ')}). Go back and enter the right one.</li>}
                </ul>
              </div>
            </div>
          )}

          <div className='grid gap-3 md:grid-cols-3'>
            {SLOTS.map(({ kind, label, icon: Icon }) => {
              const reading = readings.find((item) => item.kind === kind);
              const problem = reading?.error || mismatched.includes(reading);
              return (
                <div key={kind} className={`rounded-xl border p-4 ${!reading ? 'border-dashed border-neutral-300 bg-white' : problem ? 'border-red-200 bg-white' : 'border-neutral-200 bg-white'}`}>
                  <div className='flex items-center gap-2 text-sm font-medium text-neutral-900'>
                    <Icon className='size-4 text-neutral-400' />
                    {label}
                    {reading && (problem ? <CircleAlert className='ml-auto size-4 text-red-600' /> : <CircleCheck className='ml-auto size-4 text-brand-600' />)}
                  </div>
                  {!reading && <p className='mt-2 text-sm text-neutral-400'>{revisionOf ? 'Keeping the current one' : 'Not added'}</p>}
                  {reading && (
                    <dl className='mt-2 space-y-0.5 text-xs text-neutral-500'>
                      <dt className='sr-only'>File</dt>
                      <dd className='truncate text-neutral-700' title={reading.fileName}>{reading.fileName}</dd>
                      {!reading.error && (
                        <>
                          <dd>{`PO ${reading.poNumber}${reading.reference && reading.reference !== reading.poNumber ? ` · ref ${reading.reference}` : ''}`}</dd>
                          <dd>{reading.party}</dd>
                          <dd>{`${reading.lines.length} lines read`}</dd>
                          <dd>{SOURCES[reading.source]}</dd>
                          {reading.upload && (
                            <dd className='flex flex-wrap items-center gap-x-2 pt-1'>
                              <span>{reading.upload.status === 'READ' ? `Textract read ${reading.upload.pages} ${reading.upload.pages === 1 ? 'page' : 'pages'}` : 'Stored securely'}</span>
                              <a
                                href={`/api/reports/uploads/${reading.upload.id}/file`}
                                target='_blank'
                                rel='noopener noreferrer'
                                data-track='exception-reports.view-file'
                                className='inline-flex cursor-pointer items-center gap-1 font-medium text-brand-700 hover:underline'>
                                View file
                                <ExternalLink className='size-3' />
                              </a>
                            </dd>
                          )}
                        </>
                      )}
                      {problem && (
                        <dd className='pt-1'>
                          <Button
                            tone='ghost'
                            data-track='exception-reports.upload-remove'
                            className='-ml-2 px-2 py-1 text-xs text-red-700'
                            onClick={() => {
                              remove(kind);
                              setStep('add');
                            }}>
                            <X className='size-3.5' />
                            Remove and go back
                          </Button>
                        </dd>
                      )}
                    </dl>
                  )}
                </div>
              );
            })}
          </div>

          {scan && (
            <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
              <div className='flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 px-4 py-3'>
                <div>
                  <h2 className='flex items-center gap-2 text-sm font-semibold text-neutral-900'>
                    <ScanLine className='size-4 text-neutral-400' />
                    Check the scanned Sales Contract
                  </h2>
                  <p className='mt-0.5 text-xs text-neutral-500'>
                    {`${scan.fields.length - flagged.length} of ${scan.fields.length} values were read confidently. ${unchecked ? `${unchecked} still ${unchecked === 1 ? 'needs' : 'need'} checking.` : 'The doubtful ones are all checked.'}`}
                  </p>
                </div>
                <ul className='flex flex-wrap gap-x-3 gap-y-1 text-xs text-neutral-500'>
                  {[['bg-brand-500/40', 'Read confidently'], ['bg-amber-400', 'Confirm'], ['bg-red-500', 'Enter by hand']].map(([colour, label]) => (
                    <li key={label} className='flex items-center gap-1.5'>
                      <span className={`size-2.5 rounded-sm ${colour}`} />
                      {label}
                    </li>
                  ))}
                </ul>
              </div>
              <div className='grid lg:grid-cols-2'>
                <div className='border-b border-neutral-200 bg-neutral-50 p-4 lg:border-r lg:border-b-0'>
                  <ScanPage scan={scan} className='w-full rounded border border-neutral-200 shadow-sm'>
                    {scan.fields.map((field) => (
                      <polygon
                        key={field.id}
                        points={points(field.polygon, scan.page)}
                        strokeWidth={activeField === field.id ? 4 : 2}
                        onClick={field.route === 'accept' ? undefined : () => setActiveField(field.id)}
                        className={`${HIGHLIGHTS[field.id in answers ? 'done' : field.route]} ${field.route === 'accept' ? '' : 'cursor-pointer'}`}>
                        <title>{`${field.label}: ${Math.round(field.confidence)}% confidence`}</title>
                      </polygon>
                    ))}
                  </ScanPage>
                  <p className='mt-2 text-xs text-neutral-400'>Illustrative scan for this prototype.</p>
                </div>
                <div className='p-4'>
                  <ul className='space-y-3'>
                    {flagged.map((field) => {
                      const answered = field.id in answers;
                      const draft = drafts[field.id] ?? (field.route === 'confirm' ? field.read : '');
                      const value = answered ? answers[field.id] : draft.trim();
                      const invalid = value !== '' && !NUMBER.test(value);
                      const offBy = field.expect && NUMBER.test(value) && Number(value.replaceAll(',', '')) !== field.expect.value;
                      const xs = field.polygon.map(({ X }) => X * scan.page.width);
                      const ys = field.polygon.map(({ Y }) => Y * scan.page.height);
                      return (
                        <li
                          key={field.id}
                          onMouseEnter={() => setActiveField(field.id)}
                          onMouseLeave={() => setActiveField(null)}
                          className={`rounded-lg border p-3 transition-colors ${activeField === field.id ? 'border-brand-500' : 'border-neutral-200'}`}>
                          <div className='flex items-center gap-2'>
                            <span className='text-sm font-medium text-neutral-900'>{field.label}</span>
                            <span className='ml-auto'>
                              {answered ? <Badge tone='brand'>Checked</Badge> : <Badge tone={field.route === 'enter' ? 'danger' : 'warning'}>{`${Math.round(field.confidence)}% confidence`}</Badge>}
                            </span>
                          </div>
                          <p className='mt-0.5 text-xs text-neutral-500'>{field.reason}</p>
                          <div className='mt-2 flex flex-wrap items-center gap-3'>
                            <ScanPage
                              scan={scan}
                              viewBox={`${Math.min(...xs) - 70} ${Math.min(...ys) - 26} ${Math.max(...xs) - Math.min(...xs) + 140} ${Math.max(...ys) - Math.min(...ys) + 52}`}
                              className='h-14 w-36 shrink-0 rounded border border-neutral-200'>
                              <polygon points={points(field.polygon, scan.page)} strokeWidth='1.5' className={HIGHLIGHTS[answered ? 'done' : field.route]} />
                            </ScanPage>
                            {answered
                              ? (
                                <div className='flex flex-1 items-center justify-between gap-2'>
                                  <span className='font-mono text-sm text-neutral-900'>{value}</span>
                                  <Button
                                    tone='ghost'
                                    data-track='exception-reports.scan-change'
                                    disabled={step === 'saving'}
                                    className='px-2 py-1 text-xs'
                                    onClick={() => setAnswers((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== field.id)))}>
                                    <Pencil className='size-3.5' />
                                    Change
                                  </Button>
                                </div>
                              )
                              : (
                                <form
                                  className='flex min-w-40 flex-1 gap-2'
                                  onSubmit={(event) => {
                                    event.preventDefault();
                                    if (value && !invalid) setAnswers((current) => ({ ...current, [field.id]: value }));
                                  }}>
                                  <input
                                    aria-label={field.label}
                                    value={draft}
                                    placeholder='As on the scan'
                                    inputMode='decimal'
                                    onFocus={() => setActiveField(field.id)}
                                    onChange={(event) => setDrafts((current) => ({ ...current, [field.id]: event.target.value }))}
                                    className={`${INPUT} font-mono`} />
                                  <Button type='submit' tone='secondary' data-track='exception-reports.scan-confirm' disabled={!value || invalid}>
                                    <Check className='size-4' />
                                    {field.route === 'enter' ? 'Save' : 'Confirm'}
                                  </Button>
                                </form>
                              )}
                          </div>
                          {!answered && invalid && <p className='mt-1.5 text-xs text-red-700'>Enter a number, as written on the scan.</p>}
                          {offBy && <p className='mt-1.5 text-xs text-amber-700'>{`This doesn't equal ${field.expect.working} = ${field.expect.value.toLocaleString('en-SG')}. Keep it only if the scan really says this.`}</p>}
                        </li>
                      );
                    })}
                  </ul>
                  <p className='mt-3 text-xs text-neutral-500'>The PO's figures are hidden here on purpose, so the scan is read on its own.</p>
                </div>
              </div>
            </section>
          )}

          {readable.length > 0 && (
            <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
              <div className='border-b border-neutral-200 px-4 py-3'>
                <h2 className='flex items-center gap-2 text-sm font-semibold text-neutral-900'>
                  How the values were read
                  <Badge>Sample values</Badge>
                </h2>
                <p className='mt-0.5 text-xs text-neutral-500'>
                  {sampleOnly ? "Document storage isn't set up here, so nothing was stored. " : 'The files are stored and read, but turning the reading into lines comes with the matching engine. '}
                  {changes} values were written differently across the documents and have been standardised, so the same paper compares as the same paper.
                </p>
              </div>
              {readable.map((reading, index) => (
                <details key={reading.kind} open={index === 0} className='group border-t border-neutral-200 first-of-type:border-t-0'>
                  <summary className='flex cursor-pointer items-center gap-2 px-4 py-3 text-sm font-medium text-neutral-700 select-none hover:bg-neutral-50'>
                    {SLOTS.find((slot) => slot.kind === reading.kind).label}
                    <span className='ml-auto text-xs font-normal text-brand-700 group-open:hidden'>Show</span>
                    <span className='ml-auto hidden text-xs font-normal text-brand-700 group-open:inline'>Hide</span>
                  </summary>
                  <div className='overflow-x-auto'>
                    <table className='w-full text-left text-xs'>
                      <thead className='bg-neutral-50 text-neutral-500'>
                        <tr>
                          <th className='px-4 py-2 font-medium'>Stock code</th>
                          {FIELDS.map(([field, label]) => <th key={field} className='px-4 py-2 font-medium'>{label}</th>)}
                        </tr>
                      </thead>
                      <tbody className='divide-y divide-neutral-100'>
                        {reading.lines.map(({ written, standard }) => (
                          <tr key={standard.code}>
                            <td className='px-4 py-2 font-mono whitespace-nowrap text-neutral-700'>{written.code ?? <span className='text-neutral-400' title='Matched by grade, weight and size'>{`(${standard.code})`}</span>}</td>
                            {FIELDS.map(([field]) => (
                              <td key={field} className='px-4 py-2 whitespace-nowrap'>
                                {written[field] === standard[field]
                                  ? <span className='text-neutral-700'>{standard[field]}</span>
                                  : (
                                    <span className='inline-flex flex-col'>
                                      <span className='text-neutral-400 line-through'>{written[field]}</span>
                                      <span className='font-medium text-brand-700'>{standard[field]}</span>
                                    </span>
                                  )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ))}
            </section>
          )}

          {!hasSc && readable.length > 0 && !revisionOf && (
            <p className='rounded-xl border border-dashed border-neutral-300 bg-white p-4 text-sm text-neutral-500'>No Sales Contract yet. The order is saved as Awaiting SC and checked as soon as the contract is uploaded.</p>
          )}

          <div className='flex flex-wrap justify-between gap-2'>
            <Button tone='secondary' data-track='exception-reports.upload-back' disabled={step === 'saving'} onClick={() => setStep('add')}>
              <ArrowLeft className='size-4' />
              Back
            </Button>
            {unchecked > 0 && <p className='ml-auto self-center text-xs text-neutral-500'>{`Check ${unchecked} scanned ${unchecked === 1 ? 'value' : 'values'} to continue`}</p>}
            <Button data-track='exception-reports.upload-save' disabled={blocked || step === 'saving'} onClick={save}>
              {step === 'saving' ? <LoaderCircle className='size-4 animate-spin' /> : <Check className='size-4' />}
              {step === 'saving' ? 'Saving...' : hasSc || revisionOf ? 'Save and run check' : 'Save'}
            </Button>
          </div>
        </>
      )}

      {step === 'done' && (
        <section className='rounded-xl border border-neutral-200 bg-white p-6 text-center'>
          <CircleCheck className='mx-auto size-10 text-brand-600' />
          <h2 className='mt-3 text-lg font-semibold text-neutral-900'>{`PO ${target} saved`}</h2>
          <p className='mx-auto mt-1 max-w-md text-sm text-neutral-600'>
            {hasSc
              ? `${result.lines} lines checked across all three documents. ${result.blocking ? `${result.blocking} blocking ${result.blocking === 1 ? 'exception needs' : 'exceptions need'} attention` : 'Nothing blocking'}${
                result.info ? `, ${result.info} for information.` : '.'
              }`
              : 'The order is waiting for the Sales Contract. It will be checked as soon as the contract is uploaded.'}
          </p>
          <div className='mt-5 flex flex-wrap justify-center gap-2'>
            <Button tone='secondary' data-track='exception-reports.upload-another' onClick={restart}>
              <Upload className='size-4' />
              Upload another
            </Button>
            <Link
              href={`/admin/exception-reports/${encodeURIComponent(target)}`}
              data-track='exception-reports.upload-open-order'
              className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700'>
              {hasSc ? 'Review the tally' : 'Open the order'}
              <ArrowRight className='size-4' />
            </Link>
          </div>
        </section>
      )}
    </div>
  );
};

export default UploadForm;
