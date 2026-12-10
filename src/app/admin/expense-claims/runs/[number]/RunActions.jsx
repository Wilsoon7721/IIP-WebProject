'use client';

import { setTask } from '@/components/BackgroundTasks';
import { currentFlowId } from '@/components/Clickstream';
import { Badge } from '@/components/DataTable';
import Dialog, { Button, DialogActions, Field, INPUT, useSubmit } from '@/components/Dialog';
import DocumentPage, { PAGE_WIDTH, points, renderPages } from '@/components/DocumentPage';
import { ActorName, OutcomeBadge } from '@/components/Observatory';
import Tooltip from '@/components/Tooltip';
import { Check, ExternalLink, Eye, EyeOff, History, LoaderCircle, Lock, Pencil, RefreshCw, RotateCcw, ScanLine } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

const HIGHLIGHT = 'fill-amber-400/25 stroke-amber-500';
const RESOLUTIONS = {
  ACCEPTED: {
    verb: 'Accept',
    done: 'Accept problem',
    hint: 'The difference is correct but acceptable.',
    reasons: ['Approved by the Finance manager', 'Staff provided a corrected receipt', 'Card statement shows this SGD amount', 'Corrected in InfoTech']
  },
  IGNORED: {
    verb: 'Ignore',
    done: 'Ignore problem',
    hint: "This check is wrong or doesn't apply here.",
    reasons: ['The receipt was misread', 'Not a duplicate: a separate purchase', "This check doesn't apply to this claim"]
  }
};

/** Accept or Ignore an open problem with a reason, or Revert one that was resolved */
const VALID = { total: /^\d[\d,]*(\.\d{1,2})?$/, gst: /^\d[\d,]*(\.\d{1,2})?$/, date: /^20\d{2}-\d{2}-\d{2}$/, currency: /^[A-Z]{3}$/ };

/** Sets a receipt value as written on the receipt, then checks the run again */
export const CorrectReceiptValue = ({ runId, receiptId, field, label, current, prompt = false }) => {
  const [editing, setEditing] = useState(prompt);
  const [value, setValue] = useState(current ?? '');
  const { submit, pending, error } = useSubmit(() => setEditing(false));
  const cleaned = value.trim().replaceAll(',', '');
  const valid = VALID[field].test(field === 'currency' ? cleaned.toUpperCase() : cleaned);

  if (!editing)
    return (
      <Button tone='ghost' data-track='expense-claims.correct-open' className='px-2 py-1 text-xs' onClick={() => setEditing(true)}>
        <Pencil className='size-3.5' />
        {`Correct the ${label}`}
      </Button>
    );

  return (
    <form
      className='flex flex-wrap items-center gap-2'
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) submit(`/api/claims/runs/${runId}/check`, 'POST', { corrections: { [receiptId]: { [field]: field === 'currency' ? cleaned.toUpperCase() : cleaned } } });
      }}>
      <input
        aria-label={`The ${label} as on the receipt`}
        type={field === 'date' ? 'date' : 'text'}
        inputMode={field === 'total' || field === 'gst' ? 'decimal' : undefined}
        value={value}
        maxLength={field === 'currency' ? 3 : undefined}
        placeholder={field === 'gst' ? '0 if none' : 'As on the receipt'}
        onChange={(event) => setValue(event.target.value)}
        className={`${INPUT} w-40 font-mono`} />
      <Button type='submit' tone='secondary' data-track='expense-claims.correct-save' disabled={pending || !valid} className='px-2.5 py-1.5 text-xs'>
        <Check className='size-3.5' />
        {pending ? 'Checking again...' : 'Save and check again'}
      </Button>
      {value.trim() && !valid && <p className='w-full text-xs text-red-700'>{field === 'date' ? 'Pick the date on the receipt.' : field === 'currency' ? 'Enter a 3-letter code such as SGD.' : 'Enter an amount such as 12.30.'}</p>}
      {error && <p className='w-full text-xs text-red-700'>{error}</p>}
    </form>
  );
};

export const FlagActions = ({ flag, label }) => {
  const [mode, setMode] = useState(null);
  const [note, setNote] = useState('');
  const close = () => setMode(null);
  const { submit, status, pending, error, reset } = useSubmit(close);
  const router = useRouter();

  if (flag.status !== 'OPEN')
    return (
      <span className='flex flex-col items-end gap-1'>
        <Button tone='ghost' data-track='expense-claims.revert' disabled={pending} className='px-2.5 py-1.5 text-xs' onClick={() => submit(`/api/claims/flags/${flag.id}`, 'PATCH', { status: 'OPEN' })}>
          <RotateCcw className='size-3.5' />
          {pending ? 'Reverting...' : 'Revert'}
        </Button>
        {error && (
          <span role='alert' className='flex items-center gap-1.5 text-xs text-red-700'>
            {error}
            <button
              type='button'
              data-track='expense-claims.revert-reload'
              onClick={() => {
                reset();
                router.refresh();
              }}
              className='cursor-pointer font-medium underline hover:text-red-900'>
              Reload
            </button>
          </span>
        )}
      </span>
    );

  const resolution = RESOLUTIONS[mode ?? 'ACCEPTED'];
  const start = (next) => {
    setNote('');
    reset();
    setMode(next);
  };
  return (
    <>
      <span className='flex gap-1.5'>
        <Tooltip text={RESOLUTIONS.ACCEPTED.hint}>
          <Button tone='secondary' data-track='expense-claims.accept' className='px-2.5 py-1.5 text-xs' onClick={() => start('ACCEPTED')}>
            <Check className='size-3.5' />
            Accept
          </Button>
        </Tooltip>
        <Tooltip text={RESOLUTIONS.IGNORED.hint}>
          <Button tone='secondary' data-track='expense-claims.ignore' className='px-2.5 py-1.5 text-xs' onClick={() => start('IGNORED')}>
            <EyeOff className='size-3.5' />
            Ignore
          </Button>
        </Tooltip>
      </span>
      <Dialog open={mode !== null} onClose={close} title={`${resolution.verb}: ${label}`} flow={mode === 'IGNORED' ? 'claims.ignore' : 'claims.accept'}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(`/api/claims/flags/${flag.id}`, 'PATCH', { status: mode, note }, { closeAfter: 800 });
          }}>
          <div className='space-y-4 px-5 py-4'>
            <p className='text-sm text-neutral-600'>{flag.message}</p>
            <p className='text-sm font-medium text-neutral-800'>{resolution.hint}</p>
            <Field label='Reason' hint='Saved with the problem and in the audit log.'>
              <textarea required autoFocus maxLength={500} rows={3} value={note} onChange={(event) => setNote(event.target.value)} className={INPUT} />
            </Field>
            <div className='flex flex-wrap gap-1.5'>
              {resolution.reasons.map((reason) => (
                <button
                  key={reason}
                  type='button'
                  data-track='expense-claims.quick-reason'
                  onClick={() => setNote(reason)}
                  className='cursor-pointer rounded-full border border-neutral-300 px-2.5 py-1 text-xs text-neutral-700 hover:border-brand-500 hover:bg-brand-50 hover:text-brand-700'>
                  {reason}
                </button>
              ))}
            </div>
          </div>
          <DialogActions status={status} error={error}>
            <Button tone='secondary' onClick={close}>
              Cancel
            </Button>
            <Button type='submit' disabled={pending || !note.trim()}>
              {resolution.done}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
};

export const ChangesButton = ({ changes }) => {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button tone='secondary' data-track='expense-claims.changes' onClick={() => setOpen(true)}>
        <History className='size-4' />
        Changes
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title='Changes to this run' flow='claims.changes'>
        <div className='max-h-[70vh] overflow-y-auto px-5 py-4'>
          {changes.length === 0 && <p className='text-sm text-neutral-500'>Nothing has been recorded for this run yet.</p>}
          <ol className='space-y-3'>
            {changes.map((change) => (
              <li key={change.id} className='text-sm'>
                <span className='flex items-center gap-2'>
                  {change.flowId
                    ? (
                      <Link href={`/admin/audit-logs/flows/${change.flowId}`} data-track='expense-claims.change-flow' className='cursor-pointer font-medium text-neutral-900 hover:text-brand-700 hover:underline'>
                        {change.label}
                      </Link>
                    )
                    : <span className='font-medium text-neutral-900'>{change.label}</span>}
                  {change.outcome !== 'success' && <OutcomeBadge outcome={change.outcome} />}
                </span>
                <span className='block text-xs text-neutral-500'>
                  {change.at} · <ActorName name={change.userName} id={change.userId} />
                </span>
                {change.detail && <span className='block text-xs text-neutral-500'>{change.detail}</span>}
              </li>
            ))}
          </ol>
        </div>
      </Dialog>
    </>
  );
};

/** A POST button with a confirmation dialog, for re-checks, paid re-reads and closing */
export const ConfirmAction = ({ url, label, title, children, icon = 'refresh', tone = 'secondary', track, small = false, task = null }) => {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(close);
  const Icon = { refresh: RefreshCw, scan: ScanLine, lock: Lock }[icon];

  return (
    <>
      <Button
        tone={tone}
        data-track={track}
        className={small ? 'px-2 py-1 text-xs' : undefined}
        onClick={() => {
          reset();
          setOpen(true);
        }}>
        <Icon className={small ? 'size-3.5' : 'size-4'} />
        {label}
      </Button>
      <Dialog open={open} onClose={close} title={title} flow={track}>
        <div className='px-5 py-4 text-sm text-neutral-600'>{children}</div>
        <DialogActions status={status} error={error}>
          <Button tone='secondary' onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={async () => {
              if ((await submit(url, 'POST', null, { closeAfter: 800 })) && task) setTask(task.scope, { status: 'running', action: 'View', done: 0, total: 1, ...task });
            }}>
            {pending && <LoaderCircle className='size-4 animate-spin' />}
            {label}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

/** The stored receipt drawn with what was read from it */
export const ReceiptViewer = ({ receipt }) => {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState(null);
  const [shown, setShown] = useState(1);
  const fields = (receipt.reading?.fields ?? []).filter((field) => field.polygon);

  useEffect(() => {
    if (!open || pages) return;

    renderPages(`/api/claims/receipts/${receipt.id}/file`, currentFlowId())
      .then(setPages)
      .catch(() => setPages('error'));
  }, [open, pages, receipt.id]);

  const page = Array.isArray(pages) ? pages[shown - 1] : null;
  const size = { width: PAGE_WIDTH, height: page?.height ?? PAGE_WIDTH * 1.414 };
  return (
    <>
      <Button tone='ghost' data-track='expense-claims.view-receipt' className='px-2 py-1 text-xs' onClick={() => setOpen(true)}>
        <Eye className='size-3.5' />
        View
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={receipt.file_name} flow='claims.view' wide>
        <div className='grid min-h-0 flex-1 overflow-auto lg:grid-cols-[3fr_2fr]'>
          <div className='bg-neutral-50 p-4'>
            {page
              ? (
                <DocumentPage page={page} className='w-full rounded border border-neutral-200 shadow-sm'>
                  {fields
                    .filter((field) => (field.page ?? 1) === shown)
                    .map((field) => (
                      <polygon key={field.id} points={points(field.polygon, size)} strokeWidth='2' className={HIGHLIGHT}>
                        <title>{field.label}</title>
                      </polygon>
                    ))}
                </DocumentPage>
              )
              : (
                <div className='flex aspect-[1/1.2] items-center justify-center rounded border border-dashed border-neutral-300 text-xs text-neutral-500'>
                  {pages === 'error'
                    ? (
                      <span className='flex flex-col items-center gap-2'>
                        The receipt couldn't be shown.
                        <Button tone='secondary' data-track='expense-claims.receipt-retry' className='px-2.5 py-1 text-xs' onClick={() => setPages(null)}>
                          <RotateCcw className='size-3.5' />
                          Try again
                        </Button>
                      </span>
                    )
                    : <LoaderCircle className='size-4 animate-spin' />}
                </div>
              )}
            {Array.isArray(pages) && pages.length > 1 && (
              <div className='mt-2 flex gap-1'>
                {pages.map((_, index) => (
                  <button
                    key={index}
                    type='button'
                    data-track='expense-claims.receipt-page'
                    onClick={() => setShown(index + 1)}
                    className={`size-6 cursor-pointer rounded text-xs ${shown === index + 1 ? 'bg-brand-600 text-white' : 'bg-white text-neutral-600 hover:bg-neutral-100'}`}>
                    {index + 1}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className='space-y-4 p-5 text-sm'>
            <dl className='space-y-2'>
              {receipt.values.map(([term, value, corrected]) => (
                <div key={term} className='flex justify-between gap-3'>
                  <dt className='text-neutral-500'>{term}</dt>
                  <dd className='text-right text-neutral-900'>
                    {value ?? <span className='text-neutral-400'>-</span>}
                    {corrected && (
                      <span className='ml-1.5'>
                        <Badge tone='brand'>Checked by hand</Badge>
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            {receipt.reading?.lines?.length > 0 && (
              <details className='group rounded-lg border border-neutral-200'>
                <summary className='cursor-pointer px-3 py-2 text-xs font-medium text-neutral-600 select-none hover:bg-neutral-50'>Text read from the receipt</summary>
                <pre className='max-h-72 overflow-auto border-t border-neutral-200 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-neutral-700'>{receipt.reading.lines.join("\n")}</pre>
              </details>
            )}
            <a
              href={`/api/claims/receipts/${receipt.id}/file`}
              target='_blank'
              rel='noopener noreferrer'
              data-track='expense-claims.open-file'
              className='inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-700 hover:underline'>
              Open the original file
              <ExternalLink className='size-3' />
            </a>
          </div>
        </div>
      </Dialog>
    </>
  );
};
