'use client';

import { CircleAlert, RotateCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

/** The fallback an error boundary shows: what went wrong, a retry, and a way back */
const ErrorState = ({ error, retry, title = 'Something went wrong', message = "This page couldn't be loaded. It may be a brief problem, so try again.", back = { href: '/', label: 'Return Home' } }) => {
  const [retrying, setRetrying] = useState(false);
  const digest = error instanceof Error ? error.digest : null;

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section role='alert' className='flex flex-1 flex-col items-center justify-center px-4 py-16 text-center'>
      <span className='grid size-14 place-items-center rounded-xl bg-red-50 text-red-600 ring-1 ring-red-200 ring-inset'>
        <CircleAlert className='size-7' />
      </span>
      <h1 className='mt-4 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>{title}</h1>
      <p className='mt-3 max-w-lg text-base text-neutral-500'>{message}</p>
      {digest && <p className='mt-2 font-mono text-xs text-neutral-400'>{`Reference: ${digest}`}</p>}
      <div className='mt-6 flex flex-wrap justify-center gap-2'>
        {retry && (
          <button
            type='button'
            data-track='error.retry'
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              retry();
              setTimeout(() => setRetrying(false), 1500);
            }}
            className='inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60'>
            <RotateCw className={`size-4 ${retrying ? 'animate-spin' : ''}`} />
            {retrying ? 'Trying again...' : 'Try again'}
          </button>
        )}
        {back && (
          <Link
            href={back.href}
            className='inline-flex cursor-pointer items-center justify-center rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-50'>
            {back.label}
          </Link>
        )}
      </div>
    </section>
  );
};

export default ErrorState;
