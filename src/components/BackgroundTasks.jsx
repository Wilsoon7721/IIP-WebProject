'use client';

import { CircleAlert, CircleCheck, LoaderCircle, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'background-tasks';
const POLL_MS = 4000;
const MISSES_BEFORE_WARNING = 3;
const scopes = new Map();
const listeners = new Set();
let version = 0;
let owner;

const emit = () => {
  version++;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const scopeOf = (scope) => scopes.get(scope) ?? scopes.set(scope, { values: {}, task: null }).get(scope);
const dropSaved = () => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private windows can refuse storage
  }
};
const save = () => {
  if (!owner) return dropSaved();

  try {
    const tasks = Object.fromEntries([...scopes].filter(([, entry]) => entry.task).map(([scope, entry]) => [scope, entry.task]));
    if (Object.keys(tasks).length) localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId: owner, tasks }));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private windows can refuse storage; the bar then lasts for this tab only
  }
};

/** Clears all kept state and persisted background tasks on sign-out or account change */
export const clearAllTasks = () => {
  owner = null;
  scopes.clear();
  dropSaved();
  emit();
};

/** Like useState, but kept for the whole tab so work carries on when the page is left */
export const useKeptState = (scope, key, initial) => {
  const [fallback] = useState(initial);
  const value = useSyncExternalStore(
    subscribe,
    () => {
      const { values } = scopeOf(scope);
      return key in values ? values[key] : fallback;
    },
    () => fallback
  );
  const setValue = useCallback((next) => {
    const { values } = scopeOf(scope);
    values[key] = typeof next === 'function' ? next(key in values ? values[key] : fallback) : next;
    emit();
  }, [scope, key, fallback]);
  return [value, setValue];
};

/** A mutable box kept for the whole tab */
export const keptRef = (scope, key) => (scopeOf(scope).values[key] ??= { current: null });
export const keptValue = (scope, key) => scopeOf(scope).values[key];
export const clearScope = (scope) => {
  scopes.delete(scope);
  save();
  emit();
};

/** Shows or updates the bar for a scope. Partial patches never recreate a cleared task */
export const setTask = (scope, patch) => {
  const entry = scopeOf(scope);
  if (patch && !entry.task && !patch.status) return;

  // Each start of a task is a new attempt, so a late poll answer from an earlier one is dropped
  const restarted = patch?.status === 'running' && entry.task?.status !== 'running';
  entry.task = patch && { ...entry.task, ...patch, ...(restarted && { attempt: (entry.task?.attempt ?? 0) + 1, misses: 0, offline: false }) };
  save();
  emit();
};

/** Brings back the signed-in account's tasks from before a reload, clearing any other account's entry */
export const restoreTasks = (userId) => {
  if (typeof window === 'undefined' || userId === undefined || owner === userId) return;

  owner = userId;
  scopes.clear();
  if (!userId) {
    dropSaved();
    emit();
    return;
  }

  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    saved = null;
  }
  if (!saved || saved.userId !== userId || typeof saved.tasks !== 'object' || !saved.tasks) {
    dropSaved();
    emit();
    return;
  }

  for (const [scope, task] of Object.entries(saved.tasks)) {
    if (!task?.status || scopes.get(scope)?.task) continue;

    const stopped = task.status === 'running' && !task.poll;
    scopeOf(scope).task = stopped ? { ...task, status: 'failed', detail: 'Stopped by a reload before every file was uploaded.' } : task;
  }
  emit();
};
export const taskOf = (scope) => scopes.get(scope)?.task ?? null;
/** A scope's task, re-rendering when it changes or is brought back after a reload */
export const useTask = (scope) => useSyncExternalStore(subscribe, () => taskOf(scope), () => null);
const forget = (task) => {
  task.forget();
  clearScope(task.scope);
};

const TONES = {
  running: { icon: LoaderCircle, box: 'border-brand-200 bg-brand-50 text-brand-900', iconClass: 'animate-spin text-brand-600' },
  done: { icon: CircleCheck, box: 'border-brand-300 bg-white text-neutral-900', iconClass: 'text-brand-600' },
  failed: { icon: CircleAlert, box: 'border-red-200 bg-red-50 text-red-900', iconClass: 'text-red-600' }
};

const BackgroundTasks = ({ userId = null }) => {
  const pathname = usePathname();
  useSyncExternalStore(subscribe, () => version, () => 0);
  const tasks = [...scopes].filter(([, entry]) => entry.task).map(([scope, entry]) => ({ scope, ...entry.task }));
  const running = tasks.some((task) => task.status === 'running' && !task.poll);

  useEffect(() => {
    restoreTasks(userId);
  }, [userId]);

  useEffect(() => {
    for (const task of tasks.filter((item) => item.status !== 'running' && !item.hidden)) {
      if (task.href === pathname && task.forget) forget(task);
      else if (task.href === pathname || task.page === pathname) setTask(task.scope, task.resume ? { hidden: true } : null);
    }
  }, [tasks, pathname]);

  const polled = tasks.filter((task) => task.status === 'running' && task.poll).map((task) => task.poll).join(' ');
  useEffect(() => {
    if (!polled) return;

    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;

      busy = true;
      try {
        for (const [scope, { task }] of scopes) {
          if (task?.status !== 'running' || !task.poll) continue;

          const patch = await fetch(task.poll).then((response) => (response.ok ? response.json() : null)).catch(() => null);
          const current = taskOf(scope);
          if (current?.status !== 'running' || current.attempt !== task.attempt) continue;
          // Polling carries on through an outage; the bar says so after a few misses in a row
          if (!patch) {
            const misses = (current.misses ?? 0) + 1;
            setTask(scope, { misses, offline: misses >= MISSES_BEFORE_WARNING });
            continue;
          }

          setTask(scope, { ...patch, misses: 0, offline: false, ...(patch.status !== 'running' && { action: task.doneAction ?? task.action }) });
        }
      } finally {
        busy = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [polled]);

  useEffect(() => {
    if (!running) return;

    const warn = (event) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const shown = tasks.filter((task) => !task.hidden && TONES[task.status] && (task.status === 'running' || ![task.href, task.page].includes(pathname)));
  if (!userId || !shown.length) return null;

  return (
    <div className='sticky top-14 z-20 space-y-2 px-4 pt-3 sm:px-6 lg:top-0 lg:px-8 2xl:px-12' role='status' aria-live='polite'>
      {shown.map((task) => {
        const { icon: Icon, box, iconClass } = TONES[task.status];
        const percent = task.total ? Math.round((task.done / task.total) * 100) : null;
        return (
          <div key={task.scope} className={`overflow-hidden rounded-xl border shadow-sm ${box}`}>
            <div className='flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-sm'>
              <Icon className={`size-4 shrink-0 ${iconClass}`} />
              <div className='min-w-0 flex-1'>
                <p className='truncate font-medium'>{task.title}</p>
                {task.detail && <p className='truncate text-xs text-neutral-600'>{task.detail}</p>}
                {task.status === 'running' && task.offline && <p className='truncate text-xs text-amber-700'>Can't reach the server right now. Still trying...</p>}
              </div>
              {task.status === 'running' && task.total > 0 && <span className='text-xs text-brand-800 tabular-nums'>{`${task.done} of ${task.total}`}</span>}
              {task.href !== pathname && (
                <Link
                  href={task.href}
                  data-track='background-task.open'
                  className={`inline-flex cursor-pointer items-center rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${task.status === 'running' ? 'text-brand-800 hover:bg-brand-100' : 'bg-brand-600 text-white hover:bg-brand-700'}`}>
                  {task.action ?? 'View'}
                </Link>
              )}
              {task.status !== 'running' && (
                <button
                  type='button'
                  data-track='background-task.dismiss'
                  aria-label='Dismiss'
                  onClick={() => (task.forget ? forget(task) : setTask(task.scope, null))}
                  className='cursor-pointer rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700'>
                  <X className='size-4' />
                </button>
              )}
            </div>
            {task.status === 'running' && (
              <div className='h-1 bg-brand-100'>
                <div className={`h-full bg-brand-500 transition-all duration-500 ${percent == null ? 'w-1/3 animate-pulse' : ''}`} style={percent == null ? undefined : { width: `${Math.max(4, percent)}%` }} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default BackgroundTasks;
