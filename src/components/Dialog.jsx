'use client';

import { closeFlow, currentFlowId, openFlow, settleFlow } from '@/components/Clickstream';
import { grants } from '@/lib/permission-nodes';
import { Check, CircleAlert, CircleX, LoaderCircle, MousePointer2, MousePointer2Off, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

export const INPUT = 'block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 disabled:bg-neutral-50 disabled:text-neutral-500';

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

/** Grouped, searchable permissions; a ticked wildcard ticks and locks what it covers, and `alsoFrom` only tags. */
export const PermissionPicker = ({ permissions, selected, onChange, isLocked, alsoFrom = () => null }) => {
  const [query, setQuery] = useState('');
  const [hideInherited, setHideInherited] = useState(false);
  const anyInherited = permissions.some((permission) => alsoFrom(permission));
  const [pages, setPages] = useState({});
  const search = query.trim().toLowerCase();
  const matches = permissions.filter((permission) => !(hideInherited && alsoFrom(permission) && !selected.includes(permission.id))).filter((permission) =>
    !search || permission.action_name.toLowerCase().includes(search) || permission.description?.toLowerCase().includes(search)
  );
  const selectedNodes = permissions.filter((permission) => selected.includes(permission.id));
  const coveredBy = (permission) =>
    selectedNodes.filter((parent) => parent.id !== permission.id && parent.action_name.endsWith('*') && grants(parent.action_name, permission.action_name)).sort((a, b) => b.action_name.length - a.action_name.length)[0]?.action_name;
  const toggle = (permission, checked) => {
    if (!checked) return onChange(selected.filter((id) => id !== permission.id));

    const covered = permission.action_name.endsWith('*') ? permissions.filter((child) => grants(permission.action_name, child.action_name)).map((child) => child.id) : [permission.id];
    onChange([...new Set([...selected, permission.id, ...covered])]);
  };
  const editable = permissions.filter((permission) => !isLocked(permission));
  const allEditableSelected = editable.length > 0 && editable.every((permission) => selected.includes(permission.id));
  const groups = Object.entries(
    matches.reduce((byArea, permission) => {
      const area = permission.action_name.includes('.') ? permission.action_name.split('.')[0] : 'global';
      return { ...byArea, [area]: [...(byArea[area] ?? []), permission] };
    }, {})
  );

  return (
    <div className='space-y-3'>
      <div className='flex gap-2'>
        <input
          type='search'
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPages({});
          }}
          placeholder='Search permissions'
          aria-label='Search permissions'
          className={`${INPUT} min-w-0 flex-1`} />
        <Button
          tone='secondary'
          className='shrink-0'
          disabled={editable.length === 0}
          onClick={() =>
            onChange(
              allEditableSelected
                ? selected.filter((id) => !editable.some((permission) => permission.id === id))
                : [...new Set([...selected, ...editable.map((permission) => permission.id)])]
            )}>
          {allEditableSelected ? <MousePointer2Off className='size-4' /> : <MousePointer2 className='size-4' />}
          {allEditableSelected ? 'Unselect all' : 'Select all'}
        </Button>
      </div>
      {anyInherited && (
        <label className='flex min-h-9 cursor-pointer items-center gap-2 text-sm text-neutral-700'>
          <input
            type='checkbox'
            checked={hideInherited}
            onChange={(event) => {
              setHideInherited(event.target.checked);
              setPages({});
            }}
            className='size-4 accent-brand-600' />
          Hide permissions already granted by their roles
        </label>
      )}
      {groups.length === 0 && (
        <p className='py-4 text-center text-sm text-neutral-400'>{!permissions.length ? 'No permissions are registered yet.' : search ? 'No permissions match your search.' : 'Every permission is already granted by their roles.'}</p>
      )}
      {groups.map(([area, items]) => {
        const page = Math.min(pages[area] ?? 0, Math.ceil(items.length / 10) - 1);
        const selectedCount = items.filter((item) => selected.includes(item.id)).length;
        return (
          <details key={area} open className='group rounded-lg border border-neutral-200'>
            <summary className='flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-neutral-800 hover:bg-neutral-50'>
              <span className='capitalize'>{area}</span>
              <span className='text-xs font-medium text-neutral-500'>
                {selectedCount} / {items.length} permissions granted
              </span>
            </summary>
            <ul className='divide-y divide-neutral-100 border-t border-neutral-200'>
              {items.slice(page * 10, page * 10 + 10).map((permission) => {
                const source = alsoFrom(permission);
                const parent = coveredBy(permission);
                const locked = Boolean(parent) || isLocked(permission);
                return (
                  <li key={permission.id}>
                    <label className={`flex min-h-11 items-start gap-3 px-3 py-2.5 text-sm ${locked ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-neutral-50'}`}>
                      <input
                        type='checkbox'
                        data-track={permission.action_name}
                        checked={Boolean(parent) || selected.includes(permission.id)}
                        disabled={locked}
                        onChange={(event) => toggle(permission, event.target.checked)}
                        className='mt-0.5 size-4 shrink-0 accent-brand-600' />
                      <span className='min-w-0 flex-1'>
                        <code className={`block break-all font-mono text-[13px] ${locked ? 'text-neutral-400' : 'text-neutral-900'}`}>{permission.action_name}</code>
                        {permission.description && <span className='block text-xs text-neutral-500'>{permission.description}</span>}
                        {parent && (
                          <span className='mt-1 block text-xs text-neutral-600'>
                            This permission cannot be changed as <code className='font-mono font-semibold text-neutral-800'>{parent}</code> is checked.
                          </span>
                        )}
                        {source && <span className='mt-1 inline-block rounded-md bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600'>Also from {source}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {items.length > 10 && (
              <div className='flex items-center justify-between border-t border-neutral-200 px-3 py-2 text-xs text-neutral-500'>
                <span>
                  {page * 10 + 1} - {Math.min(items.length, page * 10 + 10)} of {items.length}
                </span>
                <span className='flex gap-1'>
                  <Button tone='ghost' className='px-2.5 py-1.5' disabled={page === 0} onClick={() => setPages((current) => ({ ...current, [area]: page - 1 }))}>
                    Previous
                  </Button>
                  <Button tone='ghost' className='px-2.5 py-1.5' disabled={(page + 1) * 10 >= items.length} onClick={() => setPages((current) => ({ ...current, [area]: page + 1 }))}>
                    Next
                  </Button>
                </span>
              </div>
            )}
          </details>
        );
      })}
    </div>
  );
};

export const DialogColumn = ({ notices = [], children }) => {
  const notice = notices.filter(Boolean).join(' ');
  return (
    <section className='flex flex-col lg:min-h-0'>
      <div className='space-y-4 p-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto'>{children}</div>
      {notice && (
        <p title={notice} className='@container flex h-8 shrink-0 items-center gap-2 border-t border-amber-200 bg-amber-50 px-5 text-amber-900'>
          <CircleAlert className='size-3.5 shrink-0 text-amber-600' />
          <span className='min-w-0 truncate text-[clamp(0.6875rem,3.6cqi,0.8125rem)]'>{notice}</span>
        </p>
      )}
    </section>
  );
};

/** Sends a JSON request and refreshes server data; with `closeAfter` it shows "Saved" for that many ms before `onDone`. */
export const useSubmit = (onDone) => {
  const router = useRouter();
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState(null);

  const submit = async (url, method, body, { closeAfter = 0 } = {}) => {
    setStatus('saving');
    setError(null);
    const flowId = currentFlowId();
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(flowId && { 'x-flow-id': flowId }) }, body: body && JSON.stringify(body) }).catch(() => null);
    settleFlow(response?.ok ? 'succeeded' : 'failed');
    if (!response?.ok) {
      setStatus('error');
      return setError((await response?.json().catch(() => null))?.error ?? 'Something went wrong. Please try again.');
    }

    const data = await response.json().catch(() => null);
    router.refresh();
    if (!closeAfter) {
      setStatus('idle');
      onDone(data);
      return true;
    }

    setStatus('saved');
    setTimeout(() => {
      setStatus('idle');
      onDone(data);
    }, closeAfter);
    return true;
  };

  return {
    submit,
    status,
    pending: status === 'saving' || status === 'saved',
    error,
    reset: () => {
      setStatus('idle');
      setError(null);
    }
  };
};

/** A native `<dialog>` modal, open for the length of a client `flow`; `wide` is a full-screen sheet on phones and a multi-column panel from `lg` up */
const Dialog = ({ open, onClose, title, flow, wide = false, children }) => {
  const ref = useRef(null);

  useEffect(() => {
    if (open && !ref.current.open) ref.current.showModal();
    if (!open && ref.current.open) ref.current.close();
  }, [open]);

  useEffect(() => {
    if (!open || !flow) return;

    const id = openFlow(flow);
    return () => closeFlow(id);
  }, [open, flow]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className={`bg-white p-0 backdrop:bg-neutral-900/40 ${wide ? 'm-0 h-dvh max-h-none w-full max-w-none lg:m-auto lg:h-[min(56rem,90vh)] lg:w-[calc(100%-4rem)] lg:max-w-6xl lg:rounded-xl' : 'm-auto w-[calc(100%-2rem)] max-w-lg rounded-xl'}`}>
      <div className={wide ? 'flex h-full flex-col' : undefined}>
        <div className='flex shrink-0 items-center justify-between border-b border-neutral-200 px-5 py-4'>
          <h2 className='text-base font-semibold text-neutral-900 lg:text-lg'>{title}</h2>
          <button type='button' onClick={onClose} aria-label='Close' className='grid size-9 cursor-pointer place-items-center rounded-md text-neutral-500 hover:bg-neutral-100'>
            <X className='size-5' />
          </button>
        </div>
        {open && children}
      </div>
    </dialog>
  );
};

/** Sticky footer with the save status on the left and the buttons on the right. */
export const DialogActions = ({ status = 'idle', error, children }) => {
  return (
    <div className='flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-neutral-200 bg-white px-5 py-4'>
      <div role='status' aria-live='polite' className='flex min-w-0 flex-1 items-center gap-2 text-sm'>
        {status === 'saving' && (
          <>
            <LoaderCircle className='size-4 shrink-0 animate-spin text-neutral-500' />
            <span className='text-neutral-600'>Saving changes...</span>
          </>
        )}
        {status === 'saved' && (
          <>
            <Check className='size-4 shrink-0 text-brand-600' />
            <span className='font-medium text-brand-700'>Saved</span>
          </>
        )}
        {error && (
          <>
            <CircleX className='size-4 shrink-0 text-red-600' />
            <span className='text-red-700'>{error}</span>
          </>
        )}
      </div>
      <div className='ml-auto flex gap-2'>{children}</div>
    </div>
  );
};

export const ConfirmDialog = ({ open, onClose, title, flow, children, confirmLabel, onConfirm, pending, status, error }) => {
  return (
    <Dialog open={open} onClose={onClose} title={title} flow={flow}>
      <div className='px-5 py-4 text-sm text-neutral-600'>{children}</div>
      <DialogActions status={status} error={error}>
        <Button tone='secondary' onClick={onClose}>
          Cancel
        </Button>
        <Button tone='danger' onClick={onConfirm} disabled={pending}>
          {pending ? 'Working...' : confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default Dialog;
