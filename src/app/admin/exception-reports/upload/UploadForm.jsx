'use client';

import { Button, INPUT } from '@/components/Dialog';
import { ArrowLeft, ArrowRight, Check, CircleAlert, CircleCheck, FileSpreadsheet, FileText, LoaderCircle, Mail, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { readDocuments } from './sampleReading';

const SLOTS = [
  { kind: 'REORDER', label: 'Re-order report', hint: 'Excel or CSV export from the stock system', icon: FileSpreadsheet },
  { kind: 'PO', label: 'Purchase order', hint: 'The PO as sent to the supplier', icon: FileText },
  { kind: 'SC', label: 'Sales Contract', hint: "The supplier's contract, or the email it came in", icon: Mail }
];
const EXTENSIONS = ['pdf', 'xlsx', 'xls', 'csv', 'eml', 'msg'];
const MAX_BYTES = 10 * 1024 * 1024;
const STEPS = ['Add documents', 'Review what was read', 'Saved and checked'];
const FIELDS = [['grade', 'Grade'], ['gsm', 'Weight'], ['size', 'Size'], ['quantity', 'Quantity'], ['price', 'Unit price']];
const EMPTY = { REORDER: null, PO: null, SC: null };

const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const checkFile = (file) => {
  const extension = file.name.split('.').pop().toLowerCase();
  if (!EXTENSIONS.includes(extension)) return `.${extension} files can't be read. Use PDF, Excel, CSV or a saved email.`;
  if (file.size > MAX_BYTES) return `This file is ${fileSize(file.size)}. The limit is 10 MB.`;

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
    setReadings(await readDocuments(files, poNumber.trim()));
    setStep('review');
  };
  const save = () => {
    setStep('saving');
    setTimeout(() => setStep('done'), 900);
  };
  const restart = () => {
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
  const blocked = mismatched.length > 0 || unreadable.length > 0 || readable.length === 0 || !target;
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

          {readable.length > 0 && (
            <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
              <div className='border-b border-neutral-200 px-4 py-3'>
                <h2 className='text-sm font-semibold text-neutral-900'>How the values were read</h2>
                <p className='mt-0.5 text-xs text-neutral-500'>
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
