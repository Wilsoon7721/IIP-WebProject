'use client';

import { clearScope, keptRef, keptValue, restoreTasks, setTask, taskOf, useKeptState } from '@/components/BackgroundTasks';
import { closeFlow, openFlow, settleFlow } from '@/components/Clickstream';
import { Badge } from '@/components/DataTable';
import { Button, INPUT } from '@/components/Dialog';
import { ArrowLeft, ArrowRight, Check, CircleAlert, CircleCheck, ExternalLink, FileSpreadsheet, FileText, LoaderCircle, Mail, Pencil, ScanLine, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

const SLOTS = [
  { kind: 'REORDER', label: 'Re-order report', hint: 'Excel or CSV export from the stock system', icon: FileSpreadsheet },
  { kind: 'PO', label: 'Purchase order', hint: 'The PO as sent to the supplier', icon: FileText },
  { kind: 'SC', label: 'Sales Contract', hint: "The supplier's contract, or the email it came in", icon: Mail }
];
const EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'xlsx', 'xls', 'csv', 'eml', 'msg'];
const MAX_BYTES = 8 * 1024 * 1024;
const POLL_MS = 2500;
const PAGE = '/admin/exception-reports/upload';
const PAGE_WIDTH = 1000;
const RENDER_PIXELS = 1400;
const PROGRESS = { UPLOADING: 'Uploading...', READING: 'Reading with Textract...', READ: 'Read', NOT_NEEDED: 'Stored', FAILED: 'Failed' };
const STEPS = ['Add documents', 'Review what was read', 'Saved and checked'];
const FIELDS = [['grade', 'Grade'], ['gsm', 'Weight'], ['size', 'Size'], ['quantity', 'Quantity'], ['price', 'Unit price']];
const EMPTY = { REORDER: null, PO: null, SC: null };
const SOURCES = { spreadsheet: 'Read from spreadsheet', text: 'Text read directly from the PDF', scan: 'Read from a scan', email: 'Saved email' };
const HIGHLIGHTS = {
  accept: 'fill-brand-500/10 stroke-brand-500/50',
  confirm: 'fill-amber-400/30 stroke-amber-500',
  enter: 'fill-red-500/25 stroke-red-600',
  done: 'fill-brand-500/25 stroke-brand-600'
};
const NUMBER = /^\d[\d,]*(\.\d+)?$/;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (response) => response?.json().catch(() => null) ?? null;
const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const checkFile = (file) => {
  const extension = file.name.split('.').pop().toLowerCase();
  if (!EXTENSIONS.includes(extension)) return `.${extension} files can't be read. Use PDF, an image, Excel, CSV or a saved email.`;
  if (file.size > MAX_BYTES) return `This file is ${fileSize(file.size)}. The limit is 8 MB.`;

  return null;
};
const flaggedOf = (reading) => (reading.fields ?? []).filter((field) => field.route !== 'accept');
const points = (polygon, page) => polygon.map(({ X, Y }) => `${X * page.width},${Y * page.height}`).join(' ');

/** Stores one file and waits for Textract. A file restored after a reload already has an uploadId */
const storeAndRead = async (kind, file, flowId, onProgress, onStarted) => {
  const headers = { 'x-flow-id': flowId };
  let id = file.uploadId;
  if (!id) {
    const body = new FormData();
    body.set('kind', kind);
    body.set('file', file);
    onProgress('UPLOADING');
    const stored = await fetch('/api/reports/uploads', { method: 'POST', headers, body }).catch(() => null);
    const upload = await json(stored);
    if (!stored?.ok) return { error: upload?.error ?? "The file couldn't be uploaded. Please try again." };

    id = upload.id;
    if (upload.readStatus === 'NOT_NEEDED') {
      onStarted(id);
      onProgress('NOT_NEEDED');
      return { upload: { id, status: 'NOT_NEEDED' }, reading: upload.reading };
    }

    const started = await fetch(`/api/reports/uploads/${id}/read`, { method: 'POST', headers }).catch(() => null);
    if (!started?.ok) return { error: (await json(started))?.error ?? "The document couldn't be sent for reading." };
  }

  onStarted(id);
  onProgress('READING');
  for (let attempt = 0; attempt < 120; attempt++) {
    const job = await json(await fetch(`/api/reports/uploads/${id}/read`, { headers }).catch(() => null));
    if (['READ', 'NOT_NEEDED'].includes(job?.status)) {
      onProgress(job.status);
      return { upload: { id, status: job.status, pages: job.pages }, reading: job.reading };
    }
    if (job?.status === 'FAILED') return { error: job.error ?? "Textract couldn't read this document." };

    await wait(POLL_MS);
  }
  return { error: 'Reading is taking longer than expected. Try again in a minute.' };
};

/** Renders a stored PDF or image in the browser */
const renderPages = async (uploadId, flowId) => {
  const link = await json(await fetch(`/api/reports/uploads/${uploadId}/file?format=json`, { headers: { 'x-flow-id': flowId } }).catch(() => null));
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
  const pages = [];
  for (let number = 1; number <= Math.min(pdf.numPages, 10); number++) {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: RENDER_PIXELS / page.getViewport({ scale: 1 }).width });
    const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
    pages.push({ image: canvas.toDataURL('image/jpeg', 0.85), height: PAGE_WIDTH * (viewport.height / viewport.width) });
  }
  return pages;
};

/** A rendered page with highlights on top */
const ScanPage = ({ page, viewBox, className, children }) => {
  return (
    <svg viewBox={viewBox ?? `0 0 ${PAGE_WIDTH} ${page.height}`} className={className} role='img' aria-label='Document page'>
      <rect x='-200' y='-200' width={PAGE_WIDTH + 400} height={page.height + 400} fill='#e7e5df' />
      <image href={page.image} width={PAGE_WIDTH} height={page.height} preserveAspectRatio='none' />
      {children}
    </svg>
  );
};

const UploadForm = ({ revisionOf, storageReady, userId }) => {
  const scope = `reports.upload:${revisionOf ?? 'new'}`;
  const [step, setStep] = useKeptState(scope, 'step', 'add');
  const [poNumber, setPoNumber] = useKeptState(scope, 'poNumber', revisionOf ?? '');
  const [files, setFiles] = useKeptState(scope, 'files', EMPTY);
  const [slotErrors, setSlotErrors] = useKeptState(scope, 'slotErrors', {});
  const [dragging, setDragging] = useState(null);
  const [readings, setReadings] = useKeptState(scope, 'readings', []);
  const [drafts, setDrafts] = useKeptState(scope, 'drafts', {});
  const [answers, setAnswers] = useKeptState(scope, 'answers', {});
  const [activeField, setActiveField] = useState(null);
  const [progress, setProgress] = useKeptState(scope, 'progress', {});
  const [pages, setPages] = useKeptState(scope, 'pages', {});
  const [shownPage, setShownPage] = useKeptState(scope, 'shownPage', {});
  const [result, setResult] = useKeptState(scope, 'result', null);
  const [saveError, setSaveError] = useKeptState(scope, 'saveError', null);
  const flow = keptRef(scope, 'flow');
  const readRun = keptRef(scope, 'readRun');

  // After a reload, picks the batch back up from the uploads the server already has
  useEffect(() => {
    restoreTasks(userId);
    const resume = taskOf(scope)?.resume;
    if (!resume || keptValue(scope, 'step')) return;

    flow.current ??= openFlow('reports.upload');
    const restored = { ...EMPTY, ...Object.fromEntries(Object.entries(resume.uploads).map(([kind, upload]) => [kind, { name: upload.name, size: upload.size, uploadId: upload.id }])) };
    setFiles(restored);
    if (resume.po) setPoNumber(resume.po);

    read(restored, resume.po);
  }, [userId]);

  // A saved upload is forgotten once the page is left, so the next visit starts fresh
  useEffect(() => () => {
    if (keptValue(scope, 'step') !== 'done') return;

    if (flow.current) closeFlow(flow.current);

    clearScope(scope);
  }, [scope, flow]);

  const pick = (kind, file) => {
    if (!file || step === 'reading') return;

    const error = checkFile(file);
    setSlotErrors((current) => ({ ...current, [kind]: error }));
    setFiles((current) => ({ ...current, [kind]: error ? null : file }));
  };
  const remove = (kind) => {
    setFiles((current) => ({ ...current, [kind]: null }));
    setReadings((current) => current.filter((reading) => reading.kind !== kind));
    const currentTask = taskOf(scope);
    if (currentTask?.resume) {
      const uploads = Object.fromEntries(Object.entries(currentTask.resume.uploads).filter(([slot]) => slot !== kind));
      setTask(scope, Object.keys(uploads).length ? { resume: { ...currentTask.resume, uploads } } : null);
    }
  };

  const read = async (picked = files, po = poNumber.trim() || revisionOf) => {
    const runId = {};
    readRun.current = runId;
    setStep('reading');
    setDrafts({});
    setAnswers({});
    setActiveField(null);
    setProgress({});
    setSaveError(null);
    flow.current ??= openFlow('reports.upload');
    const chosenFiles = Object.entries(picked).filter(([, file]) => file);
    const task = { href: revisionOf ? `${PAGE}?po=${encodeURIComponent(revisionOf)}` : PAGE, page: PAGE, action: 'View', doneAction: 'Review documents' };
    const started = {};
    let finished = 0;
    setTask(scope, {
      ...task,
      hidden: false,
      status: 'running',
      poll: null,
      title: `Reading ${chosenFiles.length} ${chosenFiles.length === 1 ? 'document' : 'documents'}${po ? ` for PO ${po}` : ''}`,
      detail: chosenFiles.map(([, file]) => file.name).join(', '),
      done: 0,
      total: chosenFiles.length
    });
    // Once every file is in S3, the server can finish without this tab
    const onStarted = (kind, file) => (id) => {
      started[kind] = { id, name: file.name, size: file.size };
      if (readRun.current !== runId || Object.keys(started).length < chosenFiles.length) return;

      const ids = Object.values(started).map((upload) => upload.id).join(',');
      if (taskOf(scope)?.status === 'running') setTask(scope, { poll: `/api/reports/uploads/progress?ids=${ids}`, resume: { po, uploads: started } });
      else if (taskOf(scope)) setTask(scope, { resume: { po, uploads: started } });
    };
    const stored = await Promise.all(
      chosenFiles.map(async ([kind, file]) => {
        const outcome = await storeAndRead(kind, file, flow.current, (state) => setProgress((current) => ({ ...current, [kind]: state })), onStarted(kind, file));
        if (readRun.current === runId && taskOf(scope)?.status === 'running') setTask(scope, { done: ++finished });

        return outcome;
      })
    );
    if (readRun.current !== runId) return;

    const next = chosenFiles.map(([kind, file], index) => {
      const { error, upload, reading } = stored[index];
      return error || !reading ? { kind, fileName: file.name, error: error ?? 'Nothing could be read from this file.' } : { ...reading, kind, fileName: file.name, upload };
    });
    setReadings(next);
    setStep('review');

    const failed = next.filter((reading) => reading.error).length;
    const toCheck = next.reduce((count, reading) => count + (reading.error ? 0 : flaggedOf(reading).length), 0);
    const found = po || [...new Set(next.map((reading) => reading.poNumber).filter(Boolean))].join(', ');
    setTask(scope, {
      ...task,
      hidden: false,
      resume: Object.keys(started).length ? { po, uploads: started } : null,
      status: failed ? 'failed' : 'done',
      title: `Documents read${found ? ` for PO ${found}` : ''}`,
      detail: [failed && `${failed} couldn't be read`, toCheck && `${toCheck} ${toCheck === 1 ? 'value' : 'values'} to check by hand`].filter(Boolean).join(', ') || 'Ready to save and check',
      action: 'Review documents'
    });
  };

  const checks = readings.filter((reading) => !reading.error && (reading.source === 'scan' || flaggedOf(reading).length));
  useEffect(() => {
    for (const reading of checks) {
      const id = reading.upload?.id;
      if (!id || pages[id]) continue;

      setPages((current) => ({ ...current, [id]: 'loading' }));
      renderPages(id, flow.current)
        .then((rendered) => setPages((current) => ({ ...current, [id]: rendered })))
        .catch(() => setPages((current) => ({ ...current, [id]: 'error' })));
    }
  }, [checks, pages]);

  const chosen = Object.values(files).filter(Boolean).length;
  const readable = readings.filter((reading) => !reading.error);
  const detected = [...new Set(readable.map((reading) => reading.poNumber).filter(Boolean))];
  const target = poNumber.trim() || (detected.length === 1 ? detected[0] : '');
  const mismatched = readable.filter((reading) => target && reading.poNumber && reading.poNumber !== target);
  const unreadable = readings.filter((reading) => reading.error);
  const changes = readable.reduce((count, reading) => count + reading.lines.reduce((sum, { written, standard }) => sum + FIELDS.filter(([field]) => written[field] && written[field] !== standard[field]).length, 0), 0);
  const hasSc = readable.some((reading) => reading.kind === 'SC');
  const answerKey = (reading, field) => `${reading.kind}:${field.id}`;
  const unchecked = checks.reduce((count, reading) => count + flaggedOf(reading).filter((field) => !(answerKey(reading, field) in answers)).length, 0);
  const blocked = mismatched.length > 0 || unreadable.length > 0 || readable.length === 0 || !target || unchecked > 0;
  const stepIndex = { add: 0, reading: 0, review: 1, saving: 1, done: 2 }[step];

  const save = async () => {
    setStep('saving');
    setSaveError(null);
    const uploads = readable.map((reading) => ({
      id: reading.upload.id,
      corrections: Object.fromEntries(flaggedOf(reading).map((field) => [field.id, answers[answerKey(reading, field)]]))
    }));
    const response = await fetch('/api/reports/submissions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-flow-id': flow.current }, body: JSON.stringify({ poNumber: target, uploads }) }).catch(() => null);
    const saved = await json(response);
    if (!response?.ok) {
      setSaveError(saved?.error ?? "The documents couldn't be saved. Please try again.");
      return setStep('review');
    }

    setResult(saved);
    setTask(scope, null);

    settleFlow('succeeded');
    setStep('done');
  };
  const restart = () => {
    if (flow.current) closeFlow(flow.current);

    flow.current = null;
    readRun.current = null;
    setTask(scope, null);
    setProgress({});
    setFiles(EMPTY);
    setReadings([]);
    setPages({});
    setResult(null);
    setSlotErrors({});
    setPoNumber(revisionOf ?? '');
    setStep('add');
  };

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

      {!storageReady && (
        <div className='flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm'>
          <CircleAlert className='mt-0.5 size-5 shrink-0 text-amber-600' />
          <div>
            <p className='font-semibold text-amber-900'>Document storage isn't set up here</p>
            <p className='mt-0.5 text-neutral-700'>Uploads need the AWS settings described in .env.example. Ask an administrator to add them.</p>
          </div>
        </div>
      )}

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
                          if (step === 'reading') return;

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
                          step === 'reading'
                            ? 'pointer-events-none border-neutral-200 bg-neutral-50 opacity-60'
                            : dragging === kind
                            ? 'border-brand-500 bg-brand-50'
                            : error
                            ? 'border-red-300 bg-red-50'
                            : 'border-neutral-300 hover:border-brand-400 hover:bg-neutral-50'
                        }`}>
                        <Upload className={`size-5 ${error ? 'text-red-500' : 'text-neutral-400'}`} />
                        <span className='text-sm font-medium text-neutral-700'>Drop a file or browse</span>
                        <span className='text-xs text-neutral-500'>{hint}</span>
                        <input
                          type='file'
                          disabled={step === 'reading'}
                          accept={EXTENSIONS.map((extension) => `.${extension}`).join(',')}
                          className='sr-only'
                          onChange={(event) => pick(kind, event.target.files[0])} />
                      </label>
                    )}
                  {error && <p className='mt-1.5 text-xs text-red-700'>{error}</p>}
                </div>
              );
            })}
          </div>

          <div className='flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 px-5 py-4'>
            <p className='text-xs text-neutral-500'>Add whichever documents you have. The check runs once the Sales Contract is in.</p>
            <Button data-track='exception-reports.upload-read' disabled={!storageReady || chosen === 0 || step === 'reading'} onClick={() => read()}>
              {step === 'reading' ? <LoaderCircle className='size-4 animate-spin' /> : <ArrowRight className='size-4' />}
              {step === 'reading' ? `Reading ${chosen} ${chosen === 1 ? 'document' : 'documents'}...` : 'Read documents'}
            </Button>
          </div>
        </section>
      )}

      {(step === 'review' || step === 'saving') && (
        <>
          {(mismatched.length > 0 || unreadable.length > 0 || !target || saveError) && (
            <div className='flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm'>
              <CircleAlert className='mt-0.5 size-5 shrink-0 text-red-600' />
              <div>
                <p className='font-semibold text-red-800'>{saveError ? "These documents weren't saved" : 'Fix these before saving'}</p>
                <ul className='mt-1 list-disc space-y-0.5 pl-4 text-neutral-700'>
                  {saveError && <li>{saveError}</li>}
                  {unreadable.map((reading) => <li key={reading.kind}>{`${reading.fileName}: ${reading.error}`}</li>)}
                  {mismatched.map((reading) => <li key={reading.kind}>{`${reading.fileName} is for PO ${reading.poNumber}, not PO ${target}.`}</li>)}
                  {!target && readable.length > 0
                    && <li>{detected.length ? `The documents name different PO numbers (${detected.join(', ')}). Go back and enter the right one.` : 'No PO number was found in the documents. Go back and enter it.'}</li>}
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
                          <dd>
                            {reading.poNumber ? `PO ${reading.poNumber}` : 'No PO number found'}
                            {reading.reference && reading.reference !== reading.poNumber ? ` · ref ${reading.reference}` : ''}
                          </dd>
                          {reading.party && <dd>{reading.party}</dd>}
                          <dd>{`${reading.lines.length} ${reading.lines.length === 1 ? 'line' : 'lines'} read`}</dd>
                          <dd>{reading.sheet ? `${SOURCES[reading.source]}, sheet "${reading.sheet}"` : SOURCES[reading.source]}</dd>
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

          {checks.map((reading) => {
            const fields = (reading.fields ?? []).filter((field) => field.polygon);
            const flagged = flaggedOf(reading);
            const open = flagged.filter((field) => !(answerKey(reading, field) in answers)).length;
            const rendered = reading.upload ? pages[reading.upload.id] : null;
            const pageNumber = shownPage[reading.kind] ?? flagged[0]?.page ?? 1;
            const pageOf = (number) => (Array.isArray(rendered) ? rendered[number - 1] : null);
            const sizeOf = (number) => ({ width: PAGE_WIDTH, height: pageOf(number)?.height ?? PAGE_WIDTH * 1.414 });
            const pageReady = Boolean(pageOf(pageNumber));
            const title = SLOTS.find((slot) => slot.kind === reading.kind).label;
            return (
              <section key={reading.kind} className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
                <div className='flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 px-4 py-3'>
                  <div>
                    <h2 className='flex items-center gap-2 text-sm font-semibold text-neutral-900'>
                      <ScanLine className='size-4 text-neutral-400' />
                      {reading.source === 'scan' ? `Check the scanned ${title}` : `Check values in the ${title}`}
                    </h2>
                    <p className='mt-0.5 text-xs text-neutral-500'>
                      {`${fields.length - flagged.length} of ${fields.length} values were read confidently. ${open ? `${open} still ${open === 1 ? 'needs' : 'need'} checking.` : flagged.length ? 'The doubtful ones are all checked.' : ''}`}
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
                    {pageReady
                      ? (
                        <ScanPage page={pageOf(pageNumber)} className='w-full rounded border border-neutral-200 shadow-sm'>
                          {fields.filter((field) => (field.page ?? 1) === pageNumber).map((field) => (
                            <polygon
                              key={field.id}
                              points={points(field.polygon, sizeOf(pageNumber))}
                              strokeWidth={activeField === answerKey(reading, field) ? 4 : 2}
                              onClick={field.route === 'accept' ? undefined : () => setActiveField(answerKey(reading, field))}
                              className={`${HIGHLIGHTS[answerKey(reading, field) in answers ? 'done' : field.route]} ${field.route === 'accept' ? '' : 'cursor-pointer'}`}>
                              <title>{`${field.label}: ${Math.round(field.confidence)}% confidence`}</title>
                            </polygon>
                          ))}
                        </ScanPage>
                      )
                      : (
                        <div className='flex aspect-[1/1.414] w-full items-center justify-center rounded border border-dashed border-neutral-300 text-xs text-neutral-500'>
                          {rendered === 'error' ? "The page couldn't be shown. Use View file to open it." : (
                            <span className='flex items-center gap-1.5'>
                              <LoaderCircle className='size-3.5 animate-spin' />
                              Drawing the page...
                            </span>
                          )}
                        </div>
                      )}
                    <div className='mt-2 flex items-center justify-between text-xs text-neutral-400'>
                      <span>{`Page ${pageNumber} of ${reading.pages ?? 1}`}</span>
                      {(reading.pages ?? 1) > 1 && (
                        <span className='flex gap-1'>
                          {Array.from({ length: Math.min(reading.pages, 10) }, (_, index) => (
                            <button
                              key={index}
                              type='button'
                              data-track='exception-reports.scan-page'
                              onClick={() => setShownPage((current) => ({ ...current, [reading.kind]: index + 1 }))}
                              className={`size-6 cursor-pointer rounded ${pageNumber === index + 1 ? 'bg-brand-600 text-white' : 'bg-white text-neutral-600 hover:bg-neutral-100'}`}>
                              {index + 1}
                            </button>
                          ))}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className='p-4'>
                    {!flagged.length && <p className='text-sm text-neutral-500'>Every value on this document was read confidently and adds up.</p>}
                    <ul className='space-y-3'>
                      {flagged.map((field) => {
                        const key = answerKey(reading, field);
                        const answered = key in answers;
                        const draft = drafts[key] ?? (field.route === 'confirm' ? field.read : '');
                        const value = answered ? answers[key] : draft.trim();
                        const invalid = value !== '' && !NUMBER.test(value);
                        const offBy = field.expect && NUMBER.test(value) && Math.abs(Number(value.replaceAll(',', '')) - field.expect.value) > 0.01;
                        const size = sizeOf(field.page ?? 1);
                        const xs = field.polygon?.map(({ X }) => X * size.width) ?? [];
                        const ys = field.polygon?.map(({ Y }) => Y * size.height) ?? [];
                        const cropReady = Boolean(pageOf(field.page ?? 1));
                        return (
                          <li
                            key={key}
                            onMouseEnter={() => {
                              setActiveField(key);
                              setShownPage((current) => ({ ...current, [reading.kind]: field.page ?? 1 }));
                            }}
                            onMouseLeave={() => setActiveField(null)}
                            className={`rounded-lg border p-3 transition-colors ${activeField === key ? 'border-brand-500' : 'border-neutral-200'}`}>
                            <div className='flex items-center gap-2'>
                              <span className='text-sm font-medium text-neutral-900'>{field.label}</span>
                              <span className='ml-auto'>
                                {answered ? <Badge tone='brand'>Checked</Badge> : <Badge tone={field.route === 'enter' ? 'danger' : 'warning'}>{`${Math.round(field.confidence)}% confidence`}</Badge>}
                              </span>
                            </div>
                            <p className='mt-0.5 text-xs text-neutral-500'>{field.reason}</p>
                            <div className='mt-2 flex flex-wrap items-center gap-3'>
                              {field.polygon && cropReady && (
                                <ScanPage
                                  page={pageOf(field.page ?? 1)}
                                  viewBox={`${Math.min(...xs) - 70} ${Math.min(...ys) - 26} ${Math.max(...xs) - Math.min(...xs) + 140} ${Math.max(...ys) - Math.min(...ys) + 52}`}
                                  className='h-14 w-36 shrink-0 rounded border border-neutral-200'>
                                  <polygon points={points(field.polygon, size)} strokeWidth='1.5' className={HIGHLIGHTS[answered ? 'done' : field.route]} />
                                </ScanPage>
                              )}
                              {answered
                                ? (
                                  <div className='flex flex-1 items-center justify-between gap-2'>
                                    <span className='font-mono text-sm text-neutral-900'>{value}</span>
                                    <Button
                                      tone='ghost'
                                      data-track='exception-reports.scan-change'
                                      disabled={step === 'saving'}
                                      className='px-2 py-1 text-xs'
                                      onClick={() => setAnswers((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== key)))}>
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
                                      if (value && !invalid) setAnswers((current) => ({ ...current, [key]: value }));
                                    }}>
                                    <input
                                      aria-label={field.label}
                                      value={draft}
                                      placeholder='As on the document'
                                      inputMode='decimal'
                                      onFocus={() => setActiveField(key)}
                                      onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                                      className={`${INPUT} font-mono`} />
                                    <Button type='submit' tone='secondary' data-track='exception-reports.scan-confirm' disabled={!value || invalid}>
                                      <Check className='size-4' />
                                      {field.route === 'enter' ? 'Save' : 'Confirm'}
                                    </Button>
                                  </form>
                                )}
                            </div>
                            {!answered && invalid && <p className='mt-1.5 text-xs text-red-700'>Enter a number, as written on the document.</p>}
                            {offBy && <p className='mt-1.5 text-xs text-amber-700'>{`This doesn't equal ${field.expect.working} = ${field.expect.value.toLocaleString('en-SG')}. Keep it only if the document really says this.`}</p>}
                          </li>
                        );
                      })}
                    </ul>
                    <p className='mt-3 text-xs text-neutral-500'>The PO's figures are hidden here on purpose, so each document is read on its own.</p>
                  </div>
                </div>
              </section>
            );
          })}

          {readable.length > 0 && (
            <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
              <div className='border-b border-neutral-200 px-4 py-3'>
                <h2 className='flex items-center gap-2 text-sm font-semibold text-neutral-900'>
                  How the values were read
                </h2>
                <p className='mt-0.5 text-xs text-neutral-500'>
                  {`${changes} ${changes === 1 ? 'value was' : 'values were'} written differently across the documents and standardised, so the same paper compares as the same paper.`}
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
                        {reading.lines.map(({ lineNo, written, standard }, lineIndex) => (
                          <tr key={lineNo ?? standard.code ?? lineIndex}>
                            <td className='px-4 py-2 font-mono whitespace-nowrap text-neutral-700'>
                              {written.code ?? (standard.code ? <span className='text-neutral-400' title='Matched by grade, weight and size'>{`(${standard.code})`}</span> : <span className='text-neutral-400'>-</span>)}
                            </td>
                            {FIELDS.map(([field]) => (
                              <td key={field} className='px-4 py-2 whitespace-nowrap'>
                                {!written[field] || written[field] === standard[field]
                                  ? <span className={standard[field] ? 'text-neutral-700' : 'text-neutral-400'}>{standard[field] ?? '-'}</span>
                                  : (
                                    <span className='inline-flex flex-col'>
                                      <span className='text-neutral-400 line-through'>{written[field]}</span>
                                      <span className='font-medium text-brand-700'>{standard[field] ?? 'Unreadable'}</span>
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
            {unchecked > 0 && <p className='ml-auto self-center text-xs text-neutral-500'>{`Check ${unchecked} flagged ${unchecked === 1 ? 'value' : 'values'} to continue`}</p>}
            <Button data-track='exception-reports.upload-save' disabled={blocked || step === 'saving'} onClick={save}>
              {step === 'saving' ? <LoaderCircle className='size-4 animate-spin' /> : <Check className='size-4' />}
              {step === 'saving' ? 'Saving and checking...' : hasSc || revisionOf ? 'Save and run check' : 'Save'}
            </Button>
          </div>
        </>
      )}

      {step === 'done' && result && (
        <section className='rounded-xl border border-neutral-200 bg-white p-6 text-center'>
          <CircleCheck className='mx-auto size-10 text-brand-600' />
          <h2 className='mt-3 text-lg font-semibold text-neutral-900'>{`PO ${target} saved`}</h2>
          <p className='mx-auto mt-1 max-w-md text-sm text-neutral-600'>
            {result.checked
              ? [
                `${result.lines} ${result.lines === 1 ? 'line' : 'lines'} checked across the documents.`,
                result.open ? `${result.open} blocking ${result.open === 1 ? 'exception needs' : 'exceptions need'} attention` : 'Nothing blocking',
                result.info ? `, ${result.info} for information.` : '.',
                result.accepted ? ` ${result.accepted} earlier ${result.accepted === 1 ? 'acceptance was' : 'acceptances were'} carried over.` : ''
              ].join(' ').replace(' ,', ',').replace(' .', '.')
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
              {result.checked ? 'Review the tally' : 'Open the order'}
              <ArrowRight className='size-4' />
            </Link>
          </div>
        </section>
      )}
    </div>
  );
};

export default UploadForm;
