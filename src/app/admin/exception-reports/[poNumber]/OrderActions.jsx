'use client';

import Dialog, { Button, DialogActions, Field, INPUT, useSubmit } from '@/components/Dialog';
import { Check, Copy, Mail, Pencil, RotateCcw, Send } from 'lucide-react';
import { useState } from 'react';

const QUICK_REASONS = ['Supplier confirmed the figures by email', 'PO quantity was raised to meet the MOQ', 'Price agreed with the supplier separately'];

/** Sets a value as written on the document when it was misread; the order is checked again */
export const CorrectValue = ({ lineId, field, label, read, prompt = false }) => {
  const [editing, setEditing] = useState(prompt);
  const [value, setValue] = useState(read ?? '');
  const { submit, pending, error } = useSubmit(() => setEditing(false));

  if (!editing)
    return (
      <Button tone='ghost' data-track='exception-reports.correct-open' className='px-2 py-1 text-xs' onClick={() => setEditing(true)}>
        <Pencil className='size-3.5' />
        {`Correct the ${label}`}
      </Button>
    );

  return (
    <form
      className='flex flex-wrap items-center gap-2'
      onSubmit={(event) => {
        event.preventDefault();
        submit(`/api/reports/lines/${lineId}`, 'PATCH', { field, value });
      }}>
      <input
        aria-label={`The ${label} as on the document`}
        value={value}
        placeholder='As on the document'
        inputMode='decimal'
        onChange={(event) => setValue(event.target.value)}
        className={`${INPUT} w-36 font-mono`} />
      <Button type='submit' tone='secondary' data-track='exception-reports.correct-save' disabled={pending || !value.trim()} className='px-2.5 py-1.5 text-xs'>
        <Check className='size-3.5' />
        {pending ? 'Checking again...' : 'Save and check again'}
      </Button>
      {error && <p className='w-full text-xs text-red-700'>{error}</p>}
    </form>
  );
};

export const ExceptionActions = ({ exception, label }) => {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(close);

  if (exception.status === 'ACCEPTED')
    return (
      <Button tone='ghost' data-track='exception-reports.reopen' disabled={pending} className='px-2.5 py-1.5 text-xs' onClick={() => submit(`/api/reports/exceptions/${exception.id}`, 'PATCH', { status: 'OPEN' })}>
        <RotateCcw className='size-3.5' />
        {pending ? 'Reopening...' : 'Reopen'}
      </Button>
    );

  return (
    <>
      <Button
        tone='secondary'
        data-track='exception-reports.accept'
        className='px-2.5 py-1.5 text-xs'
        onClick={() => {
          setNote('');
          reset();
          setOpen(true);
        }}>
        <Check className='size-3.5' />
        Accept
      </Button>
      <Dialog open={open} onClose={close} title={`Accept: ${label}`} flow='reports.accept'>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(`/api/reports/exceptions/${exception.id}`, 'PATCH', { status: 'ACCEPTED', note }, { closeAfter: 800 });
          }}>
          <div className='space-y-4 px-5 py-4'>
            <p className='text-sm text-neutral-600'>{exception.message}</p>
            <Field label='Reason' hint='Saved with the exception and in the audit log.'>
              <textarea required autoFocus maxLength={500} rows={3} value={note} onChange={(event) => setNote(event.target.value)} className={INPUT} />
            </Field>
            <div className='flex flex-wrap gap-1.5'>
              {QUICK_REASONS.map((reason) => (
                <button
                  key={reason}
                  type='button'
                  data-track='exception-reports.quick-reason'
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
              Accept exception
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
};

/** Button to draft email for a supplier */
export const SupplierEmailButton = ({ order, exceptions }) => {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const recipient = order.seller ?? order.supplier_name;
  const subject = `PO ${order.po_number}: Sales Contract discrepancies`;
  const draft = [
    `Dear ${recipient},`,
    '',
    `We have checked your Sales Contract${order.sc_reference ? ` ${order.sc_reference}` : ''} against our Purchase Order ${order.po_reference ?? order.po_number} and found the following ${exceptions.length === 1 ? 'difference' : 'differences'}:`,
    '',
    ...exceptions.map((exception, index) => `${index + 1}. ${exception.stock_code ? `${exception.stock_code}, ` : ''}${exception.label}: our PO states ${exception.expected ?? '-'}, the Sales Contract states ${exception.actual ?? '-'}.`),
    '',
    'Please send a revised Sales Contract, or confirm the figures above.',
    '',
    'Regards,',
    'Purchasing, OVOL Singapore'
  ].join('\n');
  const [body, setBody] = useState(draft);

  return (
    <>
      <Button
        tone='secondary'
        data-track='exception-reports.email-supplier'
        onClick={() => {
          setBody(draft);
          setCopied(false);
          setOpen(true);
        }}>
        <Mail className='size-4' />
        Email supplier
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title='Email the supplier' flow='reports.email'>
        <div className='space-y-4 px-5 py-4'>
          <Field label='Subject'>
            <input readOnly value={subject} className={INPUT} />
          </Field>
          <Field label='Message' hint='Edit before sending if needed. Nothing is sent from the portal.'>
            <textarea rows={12} value={body} onChange={(event) => setBody(event.target.value)} className={`${INPUT} font-mono text-xs`} />
          </Field>
        </div>
        <DialogActions>
          <Button
            tone='secondary'
            data-track='exception-reports.copy-email'
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}>
            {copied ? <Check className='size-4' /> : <Copy className='size-4' />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <a
            href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}
            data-track='exception-reports.open-mail-app'
            className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700'>
            <Send className='size-4' />
            Open in email app
          </a>
        </DialogActions>
      </Dialog>
    </>
  );
};

// Does nothing for now. ERP sending will likely not be a thing.
export const SendToErpButton = ({ orderId, poNumber }) => {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(close);

  return (
    <>
      <Button
        data-track='exception-reports.send-to-erp'
        onClick={() => {
          reset();
          setOpen(true);
        }}>
        <Send className='size-4' />
        Send to ERP
      </Button>
      <Dialog open={open} onClose={close} title={`Send PO ${poNumber} to the ERP?`} flow='reports.erp'>
        <p className='px-5 py-4 text-sm text-neutral-600'>All three documents tally or their differences have been accepted. The order will be marked as sent and can no longer be changed here.</p>
        <DialogActions status={status} error={error}>
          <Button tone='secondary' onClick={close}>
            Cancel
          </Button>
          <Button disabled={pending} onClick={() => submit(`/api/reports/orders/${orderId}/erp`, 'POST', null, { closeAfter: 800 })}>
            Send to ERP
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};
