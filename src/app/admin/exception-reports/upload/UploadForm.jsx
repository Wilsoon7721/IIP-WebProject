'use client';

import { clearScope, keptRef, keptValue, restoreTasks, setTask, taskOf, useKeptState } from '@/components/BackgroundTasks';
import { closeFlow, openFlow, settleFlow } from '@/components/Clickstream';
import { Button, INPUT } from '@/components/Dialog';
import { ArrowLeft, ArrowRight, Check, CircleAlert, CircleCheck, ExternalLink, FileSpreadsheet, FileText, LoaderCircle, Mail, RotateCcw, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
const EMPTY = { REORDER: null, PO: null, SC: null };
const PROGRESS = { UPLOADING: 'Uploading...', READING: 'Reading with Textract...', READ: 'Read', NOT_NEEDED: 'Stored', FAILED: 'Failed' };
const STEPS = ['Add documents', 'Read and check', 'Report'];
const SOURCES = { spreadsheet: 'Read from spreadsheet', text: 'Text read directly from the PDF', scan: 'Read from a scan', email: 'Saved email' };
const orderPage = (po) => `/admin/exception-reports/${encodeURIComponent(po)}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Problems that stop documents from being saved; anything else is assumed and raised on the report */
const problemsOf = (readings, poNumber) => {
  const readable = readings.filter((reading) => !reading.error);
  const detected = [...new Set(readable.map((reading) => reading.poNumber).filter(Boolean))];
  const target = poNumber || (detected.length === 1 ? detected[0] : '');
  const problems = [
    ...readings.filter((reading) => reading.error).map((reading) => ({ kind: reading.kind, text: `${reading.fileName}: ${reading.error}` })),
    ...readable.filter((reading) => target && reading.poNumber && reading.poNumber !== target).map((reading) => ({ kind: reading.kind, text: `${reading.fileName} is for PO ${reading.poNumber}, not PO ${target}.` })),
    ...(!target && readable.length
      ? [{ text: detected.length ? `The documents name different PO numbers (${detected.join(', ')}). Go back and enter the right one.` : 'No PO number was found in the documents. Go back and enter it.' }]
      : [])
  ];
  return { target, problems, readable };
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (response) => response?.json().catch(() => null) ?? null;
const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const checkFile = (file) => {
  const extension = file.name.split('.').pop().toLowerCase();
  if (!EXTENSIONS.includes(extension)) return `.${extension} files can't be read. Use PDF, an image, Excel, CSV or a saved email.`;
  if (file.size > MAX_BYTES) return `This file is ${fileSize(file.size)}. The limit is 8 MB.`;

  return null;
};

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

const UploadForm = ({ revisionOf, storageReady, userId }) => {
  const scope = `reports.upload:${revisionOf ?? 'new'}`;
  const [step, setStep] = useKeptState(scope, 'step', 'add');
  const [poNumber, setPoNumber] = useKeptState(scope, 'poNumber', revisionOf ?? '');
  const [files, setFiles] = useKeptState(scope, 'files', EMPTY);
  const [slotErrors, setSlotErrors] = useKeptState(scope, 'slotErrors', {});
  const [dragging, setDragging] = useState(null);
  const [readings, setReadings] = useKeptState(scope, 'readings', []);
  const [progress, setProgress] = useKeptState(scope, 'progress', {});
  const [result, setResult] = useKeptState(scope, 'result', null);
  const [saveError, setSaveError] = useKeptState(scope, 'saveError', null);
  const flow = keptRef(scope, 'flow');
  const readRun = keptRef(scope, 'readRun');
  const router = useRouter();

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

  const busy = step === 'reading' || step === 'saving';
  const pick = (kind, file) => {
    if (!file || busy) return;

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

  /** Saves what was read and runs the check, then opens the report */
  const save = async (readable, target, task) => {
    setStep('saving');
    setSaveError(null);
    setTask(scope, { ...task, hidden: false, status: 'running', poll: null, title: `Checking PO ${target}...`, detail: null });
    const uploads = readable.map((reading) => ({ id: reading.upload.id }));
    const response = await fetch('/api/reports/submissions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-flow-id': flow.current }, body: JSON.stringify({ poNumber: target, uploads }) }).catch(() => null);
    const saved = await json(response);
    if (!response?.ok) {
      const error = saved?.error ?? "The documents couldn't be saved. Please try again.";
      setSaveError(error);
      setStep('problems');
      return setTask(scope, { ...task, status: 'failed', title: `PO ${target} wasn't saved`, detail: error, action: 'Fix them' });
    }

    setResult({ ...saved, poNumber: target });
    settleFlow('succeeded');
    setStep('done');
    setTask(scope, {
      status: 'done',
      poll: null,
      resume: null,
      href: orderPage(target),
      page: orderPage(target),
      title: saved.checked ? `PO ${target} checked` : `PO ${target} saved`,
      detail: saved.checked ? (saved.open ? plural(saved.open, 'blocking exception') : 'Nothing blocking') : 'Waiting for the Sales Contract',
      action: 'Open the report'
    });
    if (window.location.pathname === PAGE) router.push(orderPage(target));
  };

  const read = async (picked = files, po = poNumber.trim() || revisionOf) => {
    const runId = {};
    readRun.current = runId;
    setStep('reading');
    setProgress({});
    setSaveError(null);
    flow.current ??= openFlow('reports.upload');
    const chosenFiles = Object.entries(picked).filter(([, file]) => file);
    const task = { href: revisionOf ? `${PAGE}?po=${encodeURIComponent(revisionOf)}` : PAGE, page: PAGE, action: 'View', doneAction: 'Open the report' };
    const started = {};
    let finished = 0;
    setTask(scope, {
      ...task,
      hidden: false,
      status: 'running',
      poll: null,
      title: `Reading ${plural(chosenFiles.length, 'document')}${po ? ` for PO ${po}` : ''}`,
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

    const { target, problems, readable } = problemsOf(next, po);
    if (!problems.length) return save(readable, target, task);

    setStep('problems');
    setTask(scope, {
      ...task,
      hidden: false,
      resume: Object.keys(started).length ? { po, uploads: started } : null,
      status: 'failed',
      title: `Documents read${target ? ` for PO ${target}` : ''}`,
      detail: `${plural(problems.length, 'problem')} to fix before checking`,
      action: 'Fix them'
    });
  };

  const chosen = Object.values(files).filter(Boolean).length;
  const { target, problems, readable } = problemsOf(readings, poNumber.trim() || revisionOf);
  const stepIndex = { add: 0, reading: 1, saving: 1, problems: 1, done: 2 }[step];

  const restart = () => {
    if (flow.current) closeFlow(flow.current);

    flow.current = null;
    readRun.current = null;
    setTask(scope, null);
    setProgress({});
    setFiles(EMPTY);
    setReadings([]);
    setResult(null);
    setSaveError(null);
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

      {(step === 'add' || busy) && (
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
                  <input value={poNumber} onChange={(event) => setPoNumber(event.target.value)} placeholder='e.g. 18889' maxLength={40} disabled={busy} className={INPUT} />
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
                        <Button tone='ghost' data-track='exception-reports.upload-remove' disabled={busy} className='self-start px-2 py-1 text-xs' onClick={() => remove(kind)}>
                          <X className='size-3.5' />
                          Remove
                        </Button>
                      </div>
                    )
                    : (
                      <label
                        data-track='exception-reports.upload-pick'
                        onDragOver={(event) => {
                          if (busy) return;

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
                          busy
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
                          disabled={busy}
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
            <Button data-track='exception-reports.upload-read' disabled={!storageReady || chosen === 0 || busy} onClick={() => read()}>
              {busy ? <LoaderCircle className='size-4 animate-spin' /> : <ArrowRight className='size-4' />}
              {step === 'saving' ? 'Checking...' : busy ? `Reading ${plural(chosen, 'document')}...` : 'Read and check'}
            </Button>
          </div>
        </section>
      )}

      {step === 'problems' && (
        <>
          <div className='flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm'>
            <CircleAlert className='mt-0.5 size-5 shrink-0 text-red-600' />
            <div>
              <p className='font-semibold text-red-800'>{saveError ? "These documents weren't saved" : "These documents can't be checked yet"}</p>
              <ul className='mt-1 list-disc space-y-0.5 pl-4 text-neutral-700'>
                {saveError && <li>{saveError}</li>}
                {problems.map((problem) => <li key={problem.text}>{problem.text}</li>)}
              </ul>
            </div>
          </div>

          <div className='grid gap-3 md:grid-cols-3'>
            {SLOTS.map(({ kind, label, icon: Icon }) => {
              const reading = readings.find((item) => item.kind === kind);
              const problem = problems.some((item) => item.kind === kind);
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
                          <dd>{reading.poNumber ? `PO ${reading.poNumber}` : 'No PO number found'}</dd>
                          {reading.party && <dd>{reading.party}</dd>}
                          <dd>{`${plural(reading.lines.length, 'line')} read · ${reading.sheet ? `${SOURCES[reading.source]}, sheet "${reading.sheet}"` : SOURCES[reading.source]}`}</dd>
                          {reading.upload && (
                            <dd className='pt-1'>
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

          <div className='flex flex-wrap justify-between gap-2'>
            <Button tone='secondary' data-track='exception-reports.upload-back' onClick={() => setStep('add')}>
              <ArrowLeft className='size-4' />
              Back
            </Button>
            {!problems.length && readable.length > 0 && (
              <Button data-track='exception-reports.upload-retry' onClick={() => save(readable, target, { href: PAGE, page: PAGE, action: 'View' })}>
                <RotateCcw className='size-4' />
                Try again
              </Button>
            )}
          </div>
        </>
      )}

      {step === 'done' && result && (
        <section className='rounded-xl border border-neutral-200 bg-white p-6 text-center'>
          <CircleCheck className='mx-auto size-10 text-brand-600' />
          <h2 className='mt-3 text-lg font-semibold text-neutral-900'>{result.checked ? `PO ${result.poNumber} checked` : `PO ${result.poNumber} saved`}</h2>
          <p className='mx-auto mt-1 max-w-md text-sm text-neutral-600'>
            {result.checked
              ? result.open ? `${plural(result.open, 'blocking exception')} to look at.` : 'Nothing blocking.'
              : 'The order is waiting for the Sales Contract. It will be checked as soon as the contract is uploaded.'}
          </p>
          <div className='mt-5 flex flex-wrap justify-center gap-2'>
            <Button tone='secondary' data-track='exception-reports.upload-another' onClick={restart}>
              <Upload className='size-4' />
              Upload another
            </Button>
            <Link
              href={orderPage(result.poNumber)}
              data-track='exception-reports.upload-open-order'
              className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700'>
              Open the report
              <ArrowRight className='size-4' />
            </Link>
          </div>
        </section>
      )}
    </div>
  );
};

export default UploadForm;
