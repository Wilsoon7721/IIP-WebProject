'use client';

import { pairReceipts } from '@/app/admin/expense-claims/modules/files';
import { needsPaidRead } from '@/app/admin/expense-claims/modules/receipt';
import { displayDate, money } from '@/app/admin/expense-claims/modules/values';
import { clearScope, keptRef, keptValue, restoreTasks, setTask, taskOf, useKeptState } from '@/components/BackgroundTasks';
import { closeFlow, openFlow, settleFlow } from '@/components/Clickstream';
import { Badge } from '@/components/DataTable';
import { Button, INPUT } from '@/components/Dialog';
import DocumentPage, { loadPdf, PAGE_WIDTH, points, renderBlob, renderPages } from '@/components/DocumentPage';
import { ArrowLeft, ArrowRight, Check, CircleAlert, CircleCheck, FileSpreadsheet, FolderOpen, LoaderCircle, Pencil, ReceiptText, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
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

const STEPS = ['Add files', 'Pair', 'Read', 'Review', 'Checked'];
const RECEIPT_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg'];
const MAX_BYTES = 8 * 1024 * 1024;
const CURRENCIES = ['SGD', 'USD', 'MYR', 'EUR', 'GBP', 'JPY', 'CNY', 'AUD', 'HKD', 'THB', 'IDR'];
const HIGHLIGHTS = { accept: 'fill-brand-500/10 stroke-brand-500/50', confirm: 'fill-amber-400/30 stroke-amber-500', enter: 'fill-red-500/25 stroke-red-600', done: 'fill-brand-500/25 stroke-brand-600' };
const BLANK_FIELDS = [
  { id: 'total', label: 'Total paid', route: 'enter', reason: "The receipt couldn't be read" },
  { id: 'date', label: 'Receipt date', route: 'enter', reason: "The receipt couldn't be read" },
  { id: 'currency', label: 'Currency', route: 'confirm', value: 'SGD', read: '' },
  { id: 'gst', label: 'GST amount', route: 'confirm', value: null, read: '', reason: 'Enter 0 if the receipt shows no GST' }
];
const VALID = { total: /^\d[\d,]*(\.\d{1,2})?$/, gst: /^\d[\d,]*(\.\d{1,2})?$/, date: /^20\d{2}-\d{2}-\d{2}$/, currency: /^[A-Z]{3}$/ };

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (response) => response?.json().catch(() => null) ?? null;
const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const extensionOf = (name) => name.split('.').pop().toLowerCase();
const flaggedOf = (receipt) => (receipt.reading ? receipt.reading.fields.filter((field) => field.route !== 'accept') : BLANK_FIELDS);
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
  const [dragging, setDragging] = useState(null);
  const [run, setRun] = useKeptState(SCOPE, 'run', null);
  const [error, setError] = useKeptState(SCOPE, 'error', null);
  const [progress, setProgress] = useKeptState(SCOPE, 'progress', {});
  const [stored, setStored] = useKeptState(SCOPE, 'stored', {});
  const [pages, setPages] = useKeptState(SCOPE, 'pages', {});
  const [drafts, setDrafts] = useKeptState(SCOPE, 'drafts', {});
  const [answers, setAnswers] = useKeptState(SCOPE, 'answers', {});
  const [activeField, setActiveField] = useState(null);
  const [result, setResult] = useKeptState(SCOPE, 'result', null);
  const flow = keptRef(SCOPE, 'flow');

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
    setReceipts((current) => [...current, ...accepted.filter((file) => !current.some((existing) => existing.name === file.name))].toSorted((a, b) => a.name.localeCompare(b.name)));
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

  /** Waits for every started job, then checks the run or asks for review */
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
    const all = [...read, ...settled];
    const toCheck = all.reduce((count, receipt) => count + flaggedOf(receipt).length, 0);
    if (!toCheck && !failed) {
      setTask(SCOPE, { detail: null, title: `Checking Run #${current.number}...` });
      return check({}, current);
    }

    setStep('review');
    setTask(SCOPE, {
      status: 'done',
      title: `Receipts read for Run #${current.number}`,
      detail: [toCheck && `${plural(toCheck, 'value')} to check by hand`, failed && `${plural(failed, 'receipt')} couldn't be uploaded`].filter(Boolean).join(', '),
      action: 'Review receipts'
    });
  };

  const readAll = async () => {
    setStep('reading');
    setError(null);
    const queue = receipts.filter((item) => !stored[item.name] && item instanceof File);
    const read = Object.values(stored);
    const pending = [];
    let failed = 0;
    setTask(SCOPE, { status: 'running', title: `Reading receipts for Run #${run.number}`, detail: null, action: 'View', doneAction: 'Review receipts', href: HREF, poll: null, done: 0, total: queue.length });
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
    setTask(SCOPE, { detail: pending.length ? `Textract is reading ${plural(pending.length, 'receipt')}` : null, poll: `/api/claims/runs/${run.id}/progress`, resume: { runId: run.id } });
    return finishReading(run, read, pending, failed);
  };

  // After a reload, rebuilds the run from what the server has and waits for any reads still going
  useEffect(() => {
    restoreTasks();
    const resume = taskOf(SCOPE)?.resume;
    if (!resume || keptValue(SCOPE, 'step')) return;

    setStep('reading');
    flow.current ??= openFlow('claims.run');
    fetch(`/api/claims/runs/${resume.runId}/receipts`, { headers: headers() })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('Run not found'))))
      .then((saved) => {
        const current = { id: saved.id, number: saved.number, items: saved.items };
        const restored = saved.receipts.map((receipt) => ({ id: receipt.id, reading: receipt.reading, route: receipt.route, status: receipt.status, file: { name: receipt.file_name, size: receipt.size_bytes } }));
        setRun(current);
        setReceipts(restored.map((receipt) => receipt.file));
        setStored(Object.fromEntries(restored.filter((receipt) => receipt.status !== 'READING').map((receipt) => [receipt.file.name, receipt])));
        setProgress(Object.fromEntries(restored.map((receipt) => [receipt.file.name, receipt.status === 'READING' ? { stage: 'Reading with Textract...' } : { done: true }])));
        return finishReading(current, restored.filter((receipt) => receipt.status !== 'READING'), restored.filter((receipt) => receipt.status === 'READING'), 0);
      })
      .catch(() => {
        setStep('add');
        setTask(SCOPE, null);
      });
  }, []);

  const storedList = receipts.map((file) => stored[file.name]).filter(Boolean);
  const toReview = storedList.filter((receipt) => flaggedOf(receipt).length);
  const answerKey = (receipt, field) => `${receipt.id}:${field.id}`;
  const unchecked = toReview.reduce((count, receipt) => count + flaggedOf(receipt).filter((field) => !(answerKey(receipt, field) in answers)).length, 0);
  const failedUploads = receipts.filter((file) => progress[file.name]?.error);

  useEffect(() => {
    for (const receipt of toReview) {
      if (pages[receipt.id]) continue;

      setPages((current) => ({ ...current, [receipt.id]: 'loading' }));
      const drawn = receipt.file instanceof Blob
        ? renderBlob(receipt.file, receipt.file.type || (extensionOf(receipt.file.name) === 'pdf' ? 'application/pdf' : 'image/jpeg'))
        : renderPages(`/api/claims/receipts/${receipt.id}/file`, flow.current);
      drawn
        .then((rendered) => setPages((current) => ({ ...current, [receipt.id]: rendered })))
        .catch(() => setPages((current) => ({ ...current, [receipt.id]: 'error' })));
    }
  }, [toReview, pages]);

  const check = async (given = answers, current = run) => {
    setStep('checking');
    setError(null);
    const corrections = {};
    for (const [key, value] of Object.entries(given)) {
      const [id, field] = key.split(':');
      corrections[id] = { ...corrections[id], [field]: value };
    }
    const response = await fetch(`/api/claims/runs/${current.id}/check`, { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ corrections }) }).catch(() => null);
    const checked = await json(response);
    if (!response?.ok) {
      setError(checked?.error ?? "The run couldn't be checked. Please try again.");
      setStep('review');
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
  };

  const stepIndex = { add: 0, starting: 0, pair: 1, reading: 2, review: 3, checking: 3, done: 4 }[step];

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
                <Button data-track='expense-claims.read' disabled={receipts.length === 0} onClick={readAll}>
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

      {(step === 'reading' || step === 'review' || step === 'checking') && (
        <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
          <h2 className='border-b border-neutral-200 px-4 py-3 text-sm font-semibold text-neutral-900'>{step === 'reading' ? `Reading receipts for Run #${run.number}` : `Receipts read for Run #${run.number}`}</h2>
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

      {(step === 'review' || step === 'checking') && (
        <>
          {failedUploads.length > 0 && (
            <p className='rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800'>{`${plural(failedUploads.length, 'receipt')} couldn't be uploaded and won't be checked. Their claims will show as missing a receipt.`}</p>
          )}
          {toReview.map((receipt) => {
            const flagged = flaggedOf(receipt);
            const fields = (receipt.reading?.fields ?? []).filter((field) => field.polygon);
            const rendered = pages[receipt.id];
            const open = flagged.filter((field) => !(answerKey(receipt, field) in answers)).length;
            const firstPage = flagged.find((field) => field.page)?.page ?? 1;
            const page = Array.isArray(rendered) ? (rendered[firstPage - 1] ?? rendered[0]) : null;
            const size = { width: PAGE_WIDTH, height: page?.height ?? PAGE_WIDTH * 1.414 };
            return (
              <section key={receipt.id} className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
                <div className='flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 px-4 py-3'>
                  <div className='min-w-0'>
                    <h2 className='truncate font-mono text-sm font-semibold text-neutral-900' title={receipt.file.name}>{receipt.file.name}</h2>
                    <p className='mt-0.5 text-xs text-neutral-500'>{open ? `${plural(open, 'value')} to check.` : 'All checked.'} {receipt.reading?.vendor && `Vendor: ${receipt.reading.vendor}.`}</p>
                  </div>
                  {receipt.route && <Badge tone={ROUTES[receipt.route][1]}>{ROUTES[receipt.route][0]}</Badge>}
                </div>
                <div className='grid lg:grid-cols-2'>
                  <div className='border-b border-neutral-200 bg-neutral-50 p-4 lg:border-r lg:border-b-0'>
                    {page
                      ? (
                        <DocumentPage page={page} className='max-h-[32rem] w-full rounded border border-neutral-200 shadow-sm'>
                          {fields.filter((field) => (field.page ?? 1) === firstPage).map((field) => (
                            <polygon
                              key={field.id}
                              points={points(field.polygon, size)}
                              strokeWidth={activeField === answerKey(receipt, field) ? 5 : 2}
                              className={HIGHLIGHTS[answerKey(receipt, field) in answers ? 'done' : field.route]}>
                              <title>{`${field.label}: ${field.confidence}% confidence`}</title>
                            </polygon>
                          ))}
                        </DocumentPage>
                      )
                      : (
                        <div className='flex aspect-[1/1.2] w-full items-center justify-center rounded border border-dashed border-neutral-300 text-xs text-neutral-500'>
                          {rendered === 'error' ? "The receipt couldn't be shown." : <LoaderCircle className='size-4 animate-spin' />}
                        </div>
                      )}
                  </div>
                  <ul className='space-y-3 p-4'>
                    {flagged.map((field) => {
                      const key = answerKey(receipt, field);
                      const answered = key in answers;
                      const initial = field.id === 'date' ? (field.value ?? '') : field.id === 'currency' ? (field.value ?? 'SGD') : field.value == null ? '' : String(field.value);
                      const draft = drafts[key] ?? (field.route === 'confirm' ? initial : field.id === 'currency' ? 'SGD' : '');
                      const value = answered ? answers[key] : draft.trim();
                      const invalid = value !== '' && !VALID[field.id].test(value);
                      return (
                        <li key={key} onMouseEnter={() => setActiveField(key)} onMouseLeave={() => setActiveField(null)} className={`rounded-lg border p-3 transition-colors ${activeField === key ? 'border-brand-500' : 'border-neutral-200'}`}>
                          <div className='flex items-center gap-2'>
                            <span className='text-sm font-medium text-neutral-900'>{field.label}</span>
                            <span className='ml-auto'>
                              {answered
                                ? <Badge tone='brand'>Checked</Badge>
                                : <Badge tone={field.route === 'enter' ? 'danger' : 'warning'}>{field.route === 'enter' ? 'Enter by hand' : field.confidence ? `${field.confidence}% confidence` : 'Assumed'}</Badge>}
                            </span>
                          </div>
                          {field.reason && <p className='mt-0.5 text-xs text-neutral-500'>{field.reason}</p>}
                          {field.read && <p className='mt-0.5 truncate font-mono text-xs text-neutral-400' title={field.read}>{`Read: ${field.read}`}</p>}
                          <div className='mt-2'>
                            {answered
                              ? (
                                <div className='flex items-center justify-between gap-2'>
                                  <span className='font-mono text-sm text-neutral-900'>{field.id === 'date' ? displayDate(value) : value}</span>
                                  <Button
                                    tone='ghost'
                                    data-track='expense-claims.review-change'
                                    disabled={step === 'checking'}
                                    className='px-2 py-1 text-xs'
                                    onClick={() => setAnswers((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== key)))}>
                                    <Pencil className='size-3.5' />
                                    Change
                                  </Button>
                                </div>
                              )
                              : (
                                <form
                                  className='flex gap-2'
                                  onSubmit={(event) => {
                                    event.preventDefault();
                                    if (value && !invalid) setAnswers((current) => ({ ...current, [key]: value.replaceAll(',', '') }));
                                  }}>
                                  {field.id === 'currency'
                                    ? (
                                      <select aria-label={field.label} value={draft} onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))} className={`${INPUT} cursor-pointer`}>
                                        {[...new Set([draft, ...CURRENCIES])].map((code) => <option key={code} value={code}>{code}</option>)}
                                      </select>
                                    )
                                    : (
                                      <input
                                        aria-label={field.label}
                                        type={field.id === 'date' ? 'date' : 'text'}
                                        inputMode={field.id === 'date' ? undefined : 'decimal'}
                                        value={draft}
                                        placeholder={field.id === 'gst' ? '0 if none' : 'As on the receipt'}
                                        onFocus={() => setActiveField(key)}
                                        onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                                        className={`${INPUT} font-mono`} />
                                    )}
                                  <Button type='submit' tone='secondary' data-track='expense-claims.review-confirm' disabled={!value || invalid}>
                                    <Check className='size-4' />
                                    {field.route === 'enter' ? 'Save' : 'Confirm'}
                                  </Button>
                                </form>
                              )}
                          </div>
                          {!answered && invalid && <p className='mt-1.5 text-xs text-red-700'>{field.id === 'date' ? 'Pick the date on the receipt.' : 'Enter an amount such as 12.30.'}</p>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </section>
            );
          })}
          {toReview.length === 0 && <p className='rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-800'>Every receipt was read confidently. Nothing needs checking by hand.</p>}

          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Button tone='secondary' data-track='expense-claims.back' disabled={step === 'checking'} onClick={() => setStep('pair')}>
              <ArrowLeft className='size-4' />
              Add more receipts
            </Button>
            {unchecked > 0 && <p className='ml-auto self-center text-xs text-neutral-500'>{`Check ${plural(unchecked, 'flagged value')} to continue`}</p>}
            <Button data-track='expense-claims.check' disabled={unchecked > 0 || step === 'checking'} onClick={() => check()}>
              {step === 'checking' ? <LoaderCircle className='size-4 animate-spin' /> : <Check className='size-4' />}
              {step === 'checking' ? 'Checking...' : 'Run checks'}
            </Button>
          </div>
        </>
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
