'use client';

import { pairReceipts } from '@/app/admin/expense-claims/modules/files';
import { needsPaidRead } from '@/app/admin/expense-claims/modules/receipt';
import { displayDate, money } from '@/app/admin/expense-claims/modules/values';
import { clearScope, keptRef, keptValue, setTask, taskOf, useKeptState, useTask } from '@/components/BackgroundTasks';
import { closeFlow, openFlow, settleFlow } from '@/components/Clickstream';
import { Badge } from '@/components/DataTable';
import { Button } from '@/components/Dialog';
import { loadPdf } from '@/components/DocumentPage';
import { ArrowRight, Check, CircleAlert, CircleCheck, FileSpreadsheet, FolderOpen, LoaderCircle, ReceiptText, RotateCw, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ROUTES } from '../RunStatus';

const SCOPE = 'claims.new-run';
const HREF = '/admin/expense-claims/new';
const MAX_PAGES = 3;
const POLL_MS = 2500;
const MIN_TEXT = 40;

const box = (x0, y0, x1, y1) => [{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }];

/** Returns actual text found in PDF */
const pdfLines = async (pdf) => {
  const lines = [];
  for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number++) {
    const page = await pdf.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    const rows = [];
    for (const item of (await page.getTextContent()).items.filter((entry) => entry.str?.trim())) {
      const [, , , , x, y] = item.transform;
      const row = rows.find((candidate) => Math.abs(candidate.y - y) < Math.max(2, item.height * 0.4)) ?? rows[rows.push({ y, items: [] }) - 1];
      row.items.push({ x, y, text: item.str, width: item.width, height: item.height || 10 });
    }
    for (const row of rows.toSorted((a, b) => b.y - a.y)) {
      const items = row.items.toSorted((a, b) => a.x - b.x);
      const x0 = items[0].x / width;
      const x1 = Math.max(...items.map((item) => item.x + item.width)) / width;
      const top = 1 - (row.y + Math.max(...items.map((item) => item.height))) / height;
      lines.push({ text: items.map((item) => item.text).join(' '), confidence: 99, page: number, polygon: box(x0, top, x1, 1 - row.y / height + 0.004) });
    }
  }
  return lines;
};

/** Reads a PDF's text layer for free, null requires Textract */
const readInBrowser = async (file, onStage) => {
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return null;

  onStage('Reading the PDF text...');
  const pdf = await loadPdf(file);
  const lines = await pdfLines(pdf);
  return lines.map((line) => line.text).join('').replace(/\s/g, '').length >= MIN_TEXT ? { route: 'pdf_text', lines, pages: Math.min(pdf.numPages, MAX_PAGES) } : null;
};

const STEPS = ['Add files', 'Pair', 'Read and check', 'Checked'];
const RECEIPT_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg'];
const MAX_BYTES = 8 * 1024 * 1024;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (response) => response?.json().catch(() => null) ?? null;
const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const extensionOf = (name) => name.split('.').pop().toLowerCase();
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const filesFromDrop = async (dataTransfer) => {
  const entries = [...dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files];

  const walk = async (entry) => {
    if (entry.isFile) return [await new Promise((resolve, reject) => entry.file(resolve, reject))];

    const reader = entry.createReader();
    const children = [];
    for (let batch = await new Promise((resolve) => reader.readEntries(resolve)); batch.length; batch = await new Promise((resolve) => reader.readEntries(resolve))) children.push(...batch);
    return (await Promise.all(children.map(walk))).flat();
  };
  return (await Promise.all(entries.map(walk))).flat();
};

const NewRunForm = ({ storageReady }) => {
  const [step, setStep] = useKeptState(SCOPE, 'step', 'add');
  const [report, setReport] = useKeptState(SCOPE, 'report', null);
  const [receipts, setReceipts] = useKeptState(SCOPE, 'receipts', []);
  const [skipped, setSkipped] = useKeptState(SCOPE, 'skipped', []);
  const [duplicates, setDuplicates] = useKeptState(SCOPE, 'duplicates', []);
  const [dragging, setDragging] = useState(null);
  const [run, setRun] = useKeptState(SCOPE, 'run', null);
  const [error, setError] = useKeptState(SCOPE, 'error', null);
  const [progress, setProgress] = useKeptState(SCOPE, 'progress', {});
  const [stored, setStored] = useKeptState(SCOPE, 'stored', {});
  const [result, setResult] = useKeptState(SCOPE, 'result', null);
  const flow = keptRef(SCOPE, 'flow');
  const router = useRouter();

  // A finished run is forgotten once the page is left, so the next visit starts fresh
  useEffect(() => () => {
    if (keptValue(SCOPE, 'step') !== 'done') return;
    if (flow.current) closeFlow(flow.current);

    clearScope(SCOPE);
  }, [flow]);

  const headers = () => ({ 'x-flow-id': flow.current });
  const addReceipts = (files) => {
    const accepted = files.filter((file) => RECEIPT_EXTENSIONS.includes(extensionOf(file.name)) && file.size > 0 && file.size <= MAX_BYTES);
    setSkipped(files.filter((file) => !accepted.includes(file) && !/^\.|thumbs\.db$/i.test(file.name)).map((file) => file.name));
    // Files are told apart by name, so a name found twice in one selection (from different folders) is left out
    const counts = accepted.reduce((seen, file) => seen.set(file.name, (seen.get(file.name) ?? 0) + 1), new Map());
    setDuplicates([...counts].filter(([, count]) => count > 1).map(([name]) => name));
    setReceipts((current) => [...current, ...accepted.filter((file) => counts.get(file.name) === 1 && !current.some((existing) => existing.name === file.name))].toSorted((a, b) => a.name.localeCompare(b.name)));
  };

  const rows = (run?.items ?? []).map((item) => ({ key: item.id, claimRef: item.claim_ref, receiptDate: item.receipt_date, claimName: item.claim_name, attachmentName: item.attachment_name, item }));
  const pairing = pairReceipts(rows, receipts.map((file) => ({ key: file.name, fileName: file.name })));
  const receiptFor = (itemId) => receipts.find((file) => pairing.pairs.get(file.name) === itemId);

  const startRun = async () => {
    setStep('starting');
    setError(null);
    flow.current ??= openFlow('claims.run');
    const body = new FormData();
    body.set('report', report);
    const response = await fetch('/api/claims/runs', { method: 'POST', headers: headers(), body }).catch(() => null);
    const created = await json(response);
    if (!response?.ok) {
      setError(created?.error ?? "The report couldn't be read. Please try again.");
      return setStep('add');
    }

    setRun(created);
    setStep('pair');
  };

  /** Waits for a Textract job the server started; the webhook or a poll saves it */
  const waitForRead = async (receipt) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      const job = await json(await fetch(`/api/claims/receipts/${receipt.id}/read`, { headers: headers() }).catch(() => null));
      if (job?.status === 'READ') return { ...receipt, reading: job.reading, route: job.route ?? 'textract' };
      if (job?.status === 'FAILED') return { ...receipt, paidError: job.error ?? "Textract couldn't read it." };

      await wait(POLL_MS);
    }
    return { ...receipt, paidError: 'Textract is taking longer than expected. Enter the values by hand, or read it again from the run page.' };
  };

  /** Waits for every started job, then checks the run with the values as read */
  const finishReading = async (current, read, pending, failed) => {
    const settled = await Promise.all(
      pending.map(async (receipt) => {
        const done = await waitForRead(receipt);
        setStored((all) => ({ ...all, [receipt.file.name]: done }));
        setProgress((all) => ({ ...all, [receipt.file.name]: { done: true } }));
        setTask(SCOPE, { done: (taskOf(SCOPE)?.done ?? 0) + 1 });
        return done;
      })
    );
    if (!read.length && !settled.length && failed) {
      setError('No receipts could be uploaded. Check the files and try again.');
      setTask(SCOPE, null);
      return setStep('pair');
    }
    // Some uploads failed: stop so they can be retried, or checked without on purpose
    if (failed) {
      setTask(SCOPE, { status: 'done', title: `${plural(failed, 'receipt')} for Run #${current.number} weren't uploaded`, detail: 'Retry them or check without them', action: 'Open' });
      return setStep('upload-failed');
    }

    setTask(SCOPE, { detail: null, title: `Checking Run #${current.number}...` });
    return check(current);
  };

  const readAll = async (list = receipts) => {
    setStep('reading');
    setError(null);
    const queue = list.filter((item) => !stored[item.name] && item instanceof File);
    const read = Object.values(stored);
    const pending = [];
    const missing = [];
    let failed = 0;
    setTask(SCOPE, { status: 'running', title: `Reading receipts for Run #${run.number}`, detail: null, action: 'View', doneAction: `Open Run #${run.number}`, href: HREF, poll: null, done: 0, total: queue.length });
    for (const file of queue) {
      setTask(SCOPE, { detail: file.name });
      const update = (state) => setProgress((current) => ({ ...current, [file.name]: state }));
      let local = null;
      try {
        local = await readInBrowser(file, (stage) => update({ stage }));
      } catch {
        local = null;
      }

      update({ stage: 'Uploading...' });
      const body = new FormData();
      body.set('file', file);
      if (local?.lines.length) {
        body.set('lines', JSON.stringify(local.lines));
        body.set('route', local.route);
        body.set('pages', String(local.pages));
      }

      const response = await fetch(`/api/claims/runs/${run.id}/receipts`, { method: 'POST', headers: headers(), body }).catch(() => null);
      const saved = await json(response);
      if (!response?.ok) {
        failed++;
        missing.push(file.name);
        update({ error: saved?.error ?? "This receipt couldn't be uploaded." });
        setTask(SCOPE, { done: (taskOf(SCOPE)?.done ?? 0) + 1 });
        continue;
      }

      const receipt = { id: saved.id, reading: saved.reading, route: saved.reading ? local.route : null, file };
      if (saved.reading && !needsPaidRead(saved.reading)) {
        read.push(receipt);
        setStored((current) => ({ ...current, [file.name]: receipt }));
        update({ done: true });
        setTask(SCOPE, { done: (taskOf(SCOPE)?.done ?? 0) + 1 });
        continue;
      }

      const started = await fetch(`/api/claims/receipts/${saved.id}/read`, { method: 'POST', headers: headers() }).catch(() => null);
      if (started?.ok) {
        update({ stage: 'Reading with Textract...' });
        pending.push(receipt);
        continue;
      }

      const unread = { ...receipt, paidError: (await json(started))?.error ?? "Textract couldn't read it." };
      read.push(unread);
      setStored((current) => ({ ...current, [file.name]: unread }));
      update({ done: true });
      setTask(SCOPE, { done: (taskOf(SCOPE)?.done ?? 0) + 1 });
    }

    // Every file is in S3 now, so the server can finish the reads without this tab
    setTask(SCOPE, { detail: pending.length ? `Textract is reading ${plural(pending.length, 'receipt')}` : null, poll: `/api/claims/runs/${run.id}/progress`, resume: { runId: run.id, missing } });
    return finishReading(run, read, pending, failed);
  };

  // After a reload, rebuilds the run once the task bar brings its task back, then waits for any reads still going
  const resume = useTask(SCOPE)?.resume;
  useEffect(() => {
    if (!resume || keptValue(SCOPE, 'step')) return;

    setStep('resuming');
    flow.current ??= openFlow('claims.run');
    fetch(`/api/claims/runs/${resume.runId}/receipts`, { headers: headers() })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('Run not found'))))
      .then((saved) => {
        const current = { id: saved.id, number: saved.number, items: saved.items };
        const restored = saved.receipts.map((receipt) => ({ id: receipt.id, reading: receipt.reading, route: receipt.route, status: receipt.status, file: { name: receipt.file_name, size: receipt.size_bytes } }));
        setRun(current);
        setStored(Object.fromEntries(restored.filter((receipt) => receipt.status !== 'READING').map((receipt) => [receipt.file.name, receipt])));
        setProgress(Object.fromEntries(restored.map((receipt) => [receipt.file.name, receipt.status === 'READING' ? { stage: 'Reading with Textract...' } : { done: true }])));
        // Files that failed to upload before the reload stay listed, to be chosen again or checked without
        const missing = (resume.missing ?? []).filter((name) => !restored.some((receipt) => receipt.file.name === name));
        setReceipts([...restored.map((receipt) => receipt.file), ...missing.map((name) => ({ name, size: 0 }))]);
        setProgress((all) => ({ ...all, ...Object.fromEntries(missing.map((name) => [name, { error: 'Choose this file again to upload it.' }])) }));
        setStep('reading');
        return finishReading(current, restored.filter((receipt) => receipt.status !== 'READING'), restored.filter((receipt) => receipt.status === 'READING'), missing.length);
      })
      .catch(() => {
        setStep('add');
        setTask(SCOPE, null);
      });
  }, [resume]);

  const failedUploads = receipts.filter((file) => progress[file.name]?.error);
  const picker = useRef(null);
  // After a reload the failed files are gone from memory, so retrying asks for them again
  const retryUploads = () => (failedUploads.every((file) => file instanceof File) ? readAll() : picker.current?.click());
  const pickAgain = (event) => {
    const chosen = new Map([...event.target.files].map((file) => [file.name, file]));
    event.target.value = '';
    const list = receipts.map((file) => (!(file instanceof File) && chosen.has(file.name) ? chosen.get(file.name) : file));
    if (list.every((file, index) => file === receipts[index])) return setError('Choose the files with the same names as the ones that failed.');

    setReceipts(list);
    return readAll(list);
  };

  /** Checks the run as read; values Textract was unsure of are raised on the run page where they matter */
  const check = async (current = run) => {
    setStep('checking');
    setError(null);
    if (taskOf(SCOPE)?.resume?.missing?.length) setTask(SCOPE, { resume: { ...taskOf(SCOPE).resume, missing: [] } });

    const response = await fetch(`/api/claims/runs/${current.id}/check`, { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null);
    const checked = await json(response);
    if (!response?.ok) {
      setError(checked?.error ?? "The run couldn't be checked. Please try again.");
      setStep('unchecked');
      if (taskOf(SCOPE)) setTask(SCOPE, { status: 'failed', title: `Run #${current.number} wasn't checked`, detail: checked?.error ?? 'Please try again.', action: 'Open', href: HREF });

      return;
    }

    setResult(checked);
    settleFlow('succeeded');
    setStep('done');
    if (taskOf(SCOPE))
      setTask(SCOPE, {
        status: 'done',
        title: `Run #${current.number} checked`,
        detail: checked.blocking || checked.warnings ? `${checked.blocking} ${checked.blocking === 1 ? 'mismatch' : 'mismatches'}, ${checked.warnings} to check` : 'Nothing needs attention',
        action: `Open Run #${current.number}`,
        href: `/admin/expense-claims/runs/${current.number}`,
        page: HREF,
        forget: () => flow.current && closeFlow(flow.current)
      });
    if (window.location.pathname === HREF) router.push(`/admin/expense-claims/runs/${current.number}`);
  };

  const stepIndex = { add: 0, starting: 0, pair: 1, resuming: 2, reading: 2, 'upload-failed': 2, checking: 2, unchecked: 2, done: 3 }[step];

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
            <p className='font-semibold text-amber-900'>Receipt storage isn't set up here</p>
            <p className='mt-0.5 text-neutral-700'>Runs need the AWS settings described in .env.example, including CLAIMS_ROLE_ARN. Ask an administrator to add them.</p>
          </div>
        </div>
      )}

      {error && (
        <div className='flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm'>
          <CircleAlert className='mt-0.5 size-5 shrink-0 text-red-600' />
          <p className='text-red-800'>{error}</p>
        </div>
      )}

      {(step === 'add' || step === 'starting' || step === 'pair') && (
        <section className='rounded-xl border border-neutral-200 bg-white'>
          <div className='grid gap-4 p-5 md:grid-cols-[1fr_2fr]'>
            <div>
              <p className='mb-1.5 text-sm font-medium text-neutral-800'>Claim report</p>
              {report
                ? (
                  <div className='flex h-40 flex-col justify-between rounded-xl border border-brand-200 bg-brand-50 p-4'>
                    <div className='flex items-start gap-2'>
                      <FileSpreadsheet className='mt-0.5 size-4 shrink-0 text-brand-700' />
                      <div className='min-w-0'>
                        <p className='truncate text-sm font-medium text-neutral-900' title={report.name}>{report.name}</p>
                        <p className='text-xs text-neutral-500'>{run ? `${plural(run.items.length, 'claim')} in Run #${run.number}` : fileSize(report.size)}</p>
                      </div>
                    </div>
                    {!run && (
                      <Button tone='ghost' data-track='expense-claims.report-remove' disabled={step === 'starting'} className='self-start px-2 py-1 text-xs' onClick={() => setReport(null)}>
                        <X className='size-3.5' />
                        Remove
                      </Button>
                    )}
                  </div>
                )
                : (
                  <label
                    data-track='expense-claims.report-pick'
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragging('report');
                    }}
                    onDragLeave={() => setDragging(null)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragging(null);
                      setReport(event.dataTransfer.files[0] ?? null);
                    }}
                    className={`flex h-40 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 text-center transition-colors ${
                      dragging === 'report' ? 'border-brand-500 bg-brand-50' : 'border-neutral-300 hover:border-brand-400 hover:bg-neutral-50'
                    }`}>
                    <Upload className='size-5 text-neutral-400' />
                    <span className='text-sm font-medium text-neutral-700'>Drop the report or browse</span>
                    <span className='text-xs text-neutral-500'>Claim Group Detail Report (Individual), .xlsx or .csv</span>
                    <input type='file' accept='.xlsx,.csv' className='sr-only' onChange={(event) => setReport(event.target.files[0] ?? null)} />
                  </label>
                )}
              {run?.missingColumns?.length > 0 && <p className='mt-1.5 text-xs text-amber-700'>{`No column found for: ${run.missingColumns.join(', ')}. Those checks are skipped.`}</p>}
            </div>

            <div>
              <p className='mb-1.5 text-sm font-medium text-neutral-800'>Receipts</p>
              <div
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging('receipts');
                }}
                onDragLeave={() => setDragging(null)}
                onDrop={async (event) => {
                  event.preventDefault();
                  setDragging(null);
                  addReceipts(await filesFromDrop(event.dataTransfer));
                }}
                className={`flex min-h-40 flex-col rounded-xl border-2 border-dashed p-3 transition-colors ${dragging === 'receipts' ? 'border-brand-500 bg-brand-50' : 'border-neutral-300'}`}>
                {receipts.length === 0
                  ? (
                    <div className='flex flex-1 flex-col items-center justify-center gap-1 text-center'>
                      <ReceiptText className='size-5 text-neutral-400' />
                      <span className='text-sm font-medium text-neutral-700'>Drop receipts or a whole folder</span>
                      <span className='text-xs text-neutral-500'>PDF, PNG or JPG, named [CLAIM REF]_[STAFF ID]_[DD_MM_YYYY]_[ITEM]</span>
                    </div>
                  )
                  : (
                    <ul className='max-h-48 flex-1 space-y-1 overflow-y-auto text-xs'>
                      {receipts.map((file) => (
                        <li key={file.name} className='flex items-center gap-2 rounded px-2 py-1 hover:bg-neutral-50'>
                          <ReceiptText className='size-3.5 shrink-0 text-neutral-400' />
                          <span className='min-w-0 flex-1 truncate font-mono text-neutral-700' title={file.name}>{file.name}</span>
                          <span className='text-neutral-400'>{fileSize(file.size)}</span>
                          <button
                            type='button'
                            data-track='expense-claims.receipt-remove'
                            aria-label={`Remove ${file.name}`}
                            onClick={() => setReceipts((current) => current.filter((item) => item !== file))}
                            className='cursor-pointer rounded p-0.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700'>
                            <X className='size-3.5' />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                <div className='mt-2 flex flex-wrap gap-2'>
                  <label data-track='expense-claims.receipts-pick' className='inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50'>
                    <Upload className='size-3.5' />
                    Choose files
                    <input type='file' multiple accept={RECEIPT_EXTENSIONS.map((extension) => `.${extension}`).join(',')} className='sr-only' onChange={(event) => addReceipts([...event.target.files])} />
                  </label>
                  <label data-track='expense-claims.receipts-folder' className='inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50'>
                    <FolderOpen className='size-3.5' />
                    Choose a folder
                    <input type='file' webkitdirectory='' className='sr-only' onChange={(event) => addReceipts([...event.target.files])} />
                  </label>
                </div>
              </div>
              {duplicates.length > 0 && (
                <p className='mt-1.5 text-xs text-amber-700'>
                  {`Left out ${plural(duplicates.length, 'file name')} found more than once in what you added: ${duplicates.slice(0, 3).join(', ')}${duplicates.length > 3 ? '...' : ''}. Rename them and add them again.`}
                </p>
              )}
              {skipped.length > 0 && <p className='mt-1.5 text-xs text-amber-700'>{`Skipped ${plural(skipped.length, 'file')} that aren't PDF, PNG or JPG under 8 MB: ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '...' : ''}`}</p>}
            </div>
          </div>

          {run && (
            <div className='border-t border-neutral-200'>
              <div className='flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm'>
                <span className='font-semibold text-neutral-900'>Pairing by file name</span>
                <span className='text-brand-700'>{`${pairing.pairs.size} matched`}</span>
                {pairing.missing.length > 0 && <span className='text-red-700'>{`${pairing.missing.length} without a receipt`}</span>}
                {pairing.extra.length > 0 && <span className='text-amber-700'>{`${pairing.extra.length} not in the report`}</span>}
              </div>
              <div className='max-h-80 overflow-auto'>
                <table className='w-full text-left text-xs'>
                  <thead className='sticky top-0 bg-neutral-50 text-neutral-500'>
                    <tr>
                      {['Claim ref', 'Staff', 'Claim', 'Date', 'Amount', 'GST', 'Receipt'].map((label) => <th key={label} className='px-4 py-2 font-medium'>{label}</th>)}
                    </tr>
                  </thead>
                  <tbody className='divide-y divide-neutral-100'>
                    {rows.map(({ key, item }) => {
                      const file = receiptFor(key);
                      return (
                        <tr key={key}>
                          <td className='px-4 py-2 font-mono text-neutral-900'>{item.claim_ref}</td>
                          <td className='px-4 py-2 text-neutral-700'>{item.staff_id ?? '-'}</td>
                          <td className='px-4 py-2 text-neutral-700'>{[item.claim_code, item.claim_name].filter(Boolean).join(' · ') || '-'}</td>
                          <td className='px-4 py-2 whitespace-nowrap text-neutral-700'>{displayDate(item.receipt_date)}</td>
                          <td className='px-4 py-2 text-right whitespace-nowrap tabular-nums'>{money(item.amount)}</td>
                          <td className='px-4 py-2 text-right whitespace-nowrap tabular-nums'>{item.gst_amount ? money(item.gst_amount) : '-'}</td>
                          <td className='px-4 py-2'>{file ? <span className='font-mono text-brand-700'>{file.name}</span> : <span className='font-medium text-red-700'>No receipt</span>}</td>
                        </tr>
                      );
                    })}
                    {pairing.extra.map((receipt) => (
                      <tr key={receipt.key} className='bg-amber-50/50'>
                        <td colSpan={6} className='px-4 py-2 text-amber-800'>{receipt.name ? `Claim ${receipt.name.claimRef} isn't in the report` : "File name doesn't follow the InfoTech pattern"}</td>
                        <td className='px-4 py-2 font-mono text-neutral-700'>{receipt.fileName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className='flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 px-5 py-4'>
            <p className='text-xs text-neutral-500'>{run ? 'Missing and extra receipts are flagged in the run. You can still add files here.' : 'The report is read first, so receipts can be paired before any are uploaded.'}</p>
            {run
              ? (
                <Button data-track='expense-claims.read' disabled={receipts.length === 0} onClick={() => readAll()}>
                  <ArrowRight className='size-4' />
                  {`Read ${plural(receipts.length, 'receipt')}`}
                </Button>
              )
              : (
                <Button data-track='expense-claims.start' disabled={!storageReady || !report || step === 'starting'} onClick={startRun}>
                  {step === 'starting' ? <LoaderCircle className='size-4 animate-spin' /> : <ArrowRight className='size-4' />}
                  {step === 'starting' ? 'Reading the report...' : 'Start run'}
                </Button>
              )}
          </div>
        </section>
      )}

      {step === 'resuming' && (
        <p className='flex items-center justify-center gap-2 rounded-xl border border-neutral-200 bg-white p-6 text-sm text-neutral-600'>
          <LoaderCircle className='size-4 animate-spin' />
          Picking the run back up...
        </p>
      )}

      {run && ['reading', 'upload-failed', 'checking', 'unchecked'].includes(step) && (
        <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
          <h2 className='border-b border-neutral-200 px-4 py-3 text-sm font-semibold text-neutral-900'>
            {step === 'reading' ? `Reading receipts for Run #${run.number}` : step === 'checking' ? `Checking Run #${run.number}...` : `Receipts read for Run #${run.number}`}
          </h2>
          <ul className='divide-y divide-neutral-100'>
            {receipts.map((file) => {
              const state = progress[file.name];
              const receipt = stored[file.name];
              const of = (id) => receipt?.reading?.fields.find((field) => field.id === id)?.value;
              return (
                <li key={file.name} className='flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm'>
                  <span className='min-w-0 flex-1 truncate font-mono text-xs text-neutral-700' title={file.name}>{file.name}</span>
                  {state?.error && <span className='text-xs text-red-700'>{state.error}</span>}
                  {!state?.error && !receipt && (
                    <span className='flex items-center gap-1.5 text-xs text-neutral-500'>
                      {state && <LoaderCircle className='size-3.5 animate-spin' />}
                      {state?.stage ?? 'Waiting'}
                    </span>
                  )}
                  {receipt && (
                    <>
                      <span className='text-xs text-neutral-600 tabular-nums'>{of('total') != null ? money(of('total'), of('currency') ?? 'SGD') : 'No total read'}</span>
                      {receipt.route
                        ? (
                          <span title={ROUTES[receipt.route][2]}>
                            <Badge tone={ROUTES[receipt.route][1]}>{ROUTES[receipt.route][0]}</Badge>
                          </span>
                        )
                        : <Badge tone='danger'>Not read</Badge>}
                      {receipt.paidError && <span className='w-full text-xs text-amber-700'>{receipt.paidError}</span>}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {step === 'upload-failed' && (
        <div className='flex flex-wrap items-center justify-end gap-2'>
          <p className='mr-auto text-sm text-red-800'>{`${plural(failedUploads.length, 'receipt')} couldn't be uploaded. Checking without them shows their claims as missing a receipt.`}</p>
          <Button tone='secondary' data-track='expense-claims.check-without' onClick={() => check()}>
            Check without them
          </Button>
          <input ref={picker} type='file' multiple accept={RECEIPT_EXTENSIONS.map((extension) => `.${extension}`).join(',')} className='hidden' onChange={pickAgain} />
          <Button data-track='expense-claims.upload-retry' onClick={retryUploads}>
            <RotateCw className='size-4' />
            Retry failed uploads
          </Button>
        </div>
      )}

      {step === 'unchecked' && (
        <div className='flex justify-end'>
          <Button data-track='expense-claims.check-retry' onClick={() => check()}>
            <RotateCw className='size-4' />
            Try again
          </Button>
        </div>
      )}

      {step === 'done' && result && (
        <section className='rounded-xl border border-neutral-200 bg-white p-6 text-center'>
          {result.blocking ? <CircleAlert className='mx-auto size-10 text-red-600' /> : <CircleCheck className='mx-auto size-10 text-brand-600' />}
          <h2 className='mt-3 text-lg font-semibold text-neutral-900'>{`Run #${run.number} checked`}</h2>
          <p className='mx-auto mt-1 max-w-md text-sm text-neutral-600'>
            {`${plural(result.checked, 'claim')} and ${plural(result.receipts, 'receipt')} checked. `}
            {result.blocking || result.warnings ? `${result.blocking} ${result.blocking === 1 ? 'mismatch' : 'mismatches'}, ${result.warnings} to check` : 'Nothing needs attention'}
            {result.info ? `, ${result.info} for information.` : '.'}
            {result.accepted ? ` ${plural(result.accepted, 'earlier acceptance')} carried over.` : ''}
            {failedUploads.length ? ` ${plural(failedUploads.length, 'receipt')} couldn't be uploaded, so their claims show as missing a receipt.` : ''}
          </p>
          <div className='mt-5 flex flex-wrap justify-center gap-2'>
            <Link
              href={`/admin/expense-claims/runs/${run.number}`}
              data-track='expense-claims.open-run-done'
              className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700'>
              Open Run #{run.number}
              <ArrowRight className='size-4' />
            </Link>
          </div>
        </section>
      )}
    </div>
  );
};

export default NewRunForm;
