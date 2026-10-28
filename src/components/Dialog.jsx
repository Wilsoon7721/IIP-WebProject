'use client';

import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

export const INPUT = 'block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 shadow-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 disabled:bg-neutral-50 disabled:text-neutral-500';

export const Button = ({ tone = 'primary', className = '', ...props }) => {
  const tones = {
    primary: 'bg-brand-600 text-white hover:bg-brand-700',
    secondary: 'border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50',
    danger: 'bg-red-600 text-white hover:bg-red-700',
    ghost: 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
  };
  return (
    <button
      type='button'
      className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${tones[tone]} ${className}`}
      {...props} />
  );
};

export const Field = ({ label, hint, children }) => {
  return (
    <label className='block'>
      <span className='mb-1 block text-sm font-medium text-neutral-800'>{label}</span>
      {children}
      {hint && <span className='mt-1 block text-xs text-neutral-500'>{hint}</span>}
    </label>
  );
};

// Checkbox list of `{ id, label }` items. `isLocked` items can't be toggled.
export const Checklist = ({ items, selected, onChange, isLocked, empty }) => {
  if (items.length === 0) return <p className='text-sm text-neutral-400'>{empty}</p>;

  return (
    <div className='max-h-56 divide-y divide-neutral-100 overflow-y-auto rounded-lg border border-neutral-200'>
      {items.map((item) => {
        const locked = isLocked(item);
        return (
          <label key={item.id} className={`flex items-center gap-3 px-3 py-2 text-sm ${locked ? 'cursor-not-allowed text-neutral-400' : 'cursor-pointer text-neutral-700 hover:bg-neutral-50'}`}>
            <input
              type='checkbox'
              checked={selected.includes(item.id)}
              disabled={locked}
              onChange={(event) => onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))}
              className='size-4 accent-brand-600' />
            <span className='min-w-0 flex-1 truncate'>{item.label}</span>
            {item.hint && <span className='shrink-0 text-xs text-neutral-400'>{item.hint}</span>}
          </label>
        );
      })}
    </div>
  );
};

/** Sends a JSON request, refreshing the page's server data and calling `onDone` with the response body on success */
export const useSubmit = (onDone) => {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (url, method, body) => {
    setPending(true);
    setError(null);
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).catch(() => null);
    setPending(false);
    if (!response?.ok) return setError((await response?.json().catch(() => null))?.error ?? 'Something went wrong. Please try again.');

    onDone(await response.json().catch(() => null));
    router.refresh();
  };

  return { submit, pending, error, reset: () => setError(null) };
};

const Dialog = ({ open, onClose, title, children }) => {
  const ref = useRef(null);

  useEffect(() => {
    if (open && !ref.current.open) ref.current.showModal();
    if (!open && ref.current.open) ref.current.close();
  }, [open]);

  return (
    <dialog ref={ref} onClose={onClose} className='m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl bg-white p-0 shadow-xl backdrop:bg-neutral-900/40'>
      <div className='flex items-center justify-between border-b border-neutral-200 px-5 py-4'>
        <h2 className='text-base font-semibold text-neutral-900'>{title}</h2>
        <button type='button' onClick={onClose} aria-label='Close' className='cursor-pointer rounded-md p-1 text-neutral-500 hover:bg-neutral-100'>
          <X className='size-4' />
        </button>
      </div>
      {open && children}
    </dialog>
  );
};

export const DialogActions = ({ error, children }) => {
  return (
    <div className='border-t border-neutral-200 px-5 py-4'>
      {error && <p role='alert' className='mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700'>{error}</p>}
      <div className='flex justify-end gap-2'>{children}</div>
    </div>
  );
};

export const ConfirmDialog = ({ open, onClose, title, children, confirmLabel, onConfirm, pending, error }) => {
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <div className='px-5 py-4 text-sm text-neutral-600'>{children}</div>
      <DialogActions error={error}>
        <Button tone='secondary' onClick={onClose}>Cancel</Button>
        <Button tone='danger' onClick={onConfirm} disabled={pending}>{pending ? 'Working…' : confirmLabel}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default Dialog;
