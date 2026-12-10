'use client';

import AuthPage from '@/components/auth/AuthPage';
import { AnimatePresence, motion } from 'framer-motion';
import { CircleAlert, Eye, EyeOff, LinkIcon, Loader2, RotateCw } from 'lucide-react';
import Link from 'next/link';
import { Suspense, use, useEffect, useState } from 'react';

const inputClass =
  'block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/20 focus:outline-none disabled:bg-neutral-50 disabled:text-neutral-500';
const expiryFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' });

const skeleton = (
  <div className='space-y-5' aria-hidden='true'>
    <div className='h-7 w-3/4 animate-pulse rounded bg-neutral-200' />
    <div className='h-4 w-full animate-pulse rounded bg-neutral-100' />
    {[0, 1, 2, 3].map((index) => <div key={index} className='h-11 animate-pulse rounded-lg bg-neutral-100' />)}
  </div>
);

/** Lets an invited user set their name and password */
const CompleteAccount = ({ params }) => {
  const { token } = use(params);
  const [invite, setInvite] = useState(undefined);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);

  const [attempt, setAttempt] = useState(0);

  // A link that isn't valid is told apart from a server that couldn't be reached, which can be retried
  useEffect(() => {
    fetch(`/api/auth/invite/${encodeURIComponent(token)}`)
      .then((response) => (response.ok ? response.json() : response.status >= 500 ? { unreachable: true } : null))
      .catch(() => ({ unreachable: true }))
      .then(setInvite);
  }, [token, attempt]);

  if (invite === undefined) return skeleton;
  if (invite?.unreachable)
    return (
      <div role='alert' className='text-center'>
        <span className='mx-auto grid size-12 place-items-center rounded-full bg-red-50 text-red-600'>
          <CircleAlert className='size-5' />
        </span>
        <h2 className='mt-4 text-xl font-semibold text-neutral-900'>The invite couldn't be loaded</h2>
        <p className='mt-2 text-sm text-neutral-500'>The server couldn't be reached. Check your connection and try again.</p>
        <button
          type='button'
          data-track='invite.retry'
          onClick={() => {
            setInvite(undefined);
            setAttempt((count) => count + 1);
          }}
          className='mt-6 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700'>
          <RotateCw className='size-4' />
          Try again
        </button>
      </div>
    );
  if (!invite)
    return (
      <div className='text-center'>
        <span className='mx-auto grid size-12 place-items-center rounded-full bg-neutral-100 text-neutral-500'>
          <LinkIcon className='size-5' />
        </span>
        <h2 className='mt-4 text-xl font-semibold text-neutral-900'>This invite link can't be used</h2>
        <p className='mt-2 text-sm text-neutral-500'>It may have expired, already been used, or been replaced by a newer invite. Ask an administrator to send you a new one.</p>
        <Link href='/login' className='mt-6 inline-block text-sm font-medium text-brand-700 hover:text-brand-800'>
          Go to sign in
        </Link>
      </div>
    );

  const minLength = invite.password_min_length;
  const onSubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = { name: form.get('name'), password: form.get('password'), confirmPassword: form.get('confirmPassword') };

    if (!body.name.trim()) return setError('Please enter your name.');
    if (body.password.length < minLength) return setError(`Password must be at least ${minLength} characters.`);
    if (body.password !== body.confirmPassword) return setError('Passwords do not match.');

    setPending(true);
    setError(null);
    const response = await fetch(`/api/auth/invite/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).catch(() => null);
    if (response?.ok) return window.location.assign('/');

    const data = await response?.json().catch(() => null);
    setError(data?.error ?? (response ? 'Something went wrong. Please try again.' : 'Could not reach the server. Check your connection and try again.'));
    setPending(false);
  };

  return (
    <>
      <h2 className='text-2xl font-semibold text-neutral-900'>Complete your account</h2>
      <p className='mt-1.5 mb-8 text-sm text-neutral-500'>Set your name and a password to finish setting up your account. This link expires on {expiryFormat.format(new Date(invite.expires_at))}.</p>

      <form onSubmit={onSubmit} className='space-y-5' noValidate>
        <AnimatePresence initial={false}>
          {error && (
            <motion.div
              role='alert'
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.15 }}
              className='flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700'>
              <CircleAlert className='mt-0.5 size-4 shrink-0' />
              <span>{error}</span>
            </motion.div>
          )}
        </AnimatePresence>

        <div>
          <label htmlFor='email' className='mb-1.5 block text-sm font-medium text-neutral-700'>
            Email
          </label>
          <input id='email' name='email' type='email' autoComplete='username' value={invite.email} readOnly disabled className={inputClass} />
        </div>

        <div>
          <label htmlFor='name' className='mb-1.5 block text-sm font-medium text-neutral-700'>
            Full name
          </label>
          <input id='name' name='name' autoComplete='name' defaultValue={invite.name ?? ''} maxLength={255} required autoFocus className={inputClass} />
        </div>

        {[
          { id: 'password', label: 'Password' },
          { id: 'confirmPassword', label: 'Confirm password' }
        ].map(({ id, label }) => (
          <div key={id}>
            <label htmlFor={id} className='mb-1.5 block text-sm font-medium text-neutral-700'>
              {label}
            </label>
            <div className='relative'>
              <input id={id} name={id} type={showPasswords ? 'text' : 'password'} autoComplete='new-password' minLength={minLength} required className={`${inputClass} pr-10`} />
              <button
                type='button'
                onClick={() => setShowPasswords((current) => !current)}
                aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                className='absolute inset-y-0 right-0 grid w-10 cursor-pointer place-items-center text-neutral-400 hover:text-neutral-600'>
                {showPasswords ? <EyeOff className='size-4' /> : <Eye className='size-4' />}
              </button>
            </div>
            {id === 'password' && <p className='mt-1.5 text-xs text-neutral-500'>At least {minLength} characters. A short phrase works well.</p>}
          </div>
        ))}

        <button
          type='submit'
          disabled={pending}
          className='flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700 focus-visible:ring-3 focus-visible:ring-brand-500/30 focus-visible:outline-none disabled:cursor-wait disabled:opacity-70'>
          {pending && <Loader2 className='size-4 animate-spin' />}
          {pending ? 'Setting up...' : 'Create my account'}
        </button>
      </form>
    </>
  );
};

const InvitePage = ({ params }) => (
  <AuthPage>
    <Suspense fallback={skeleton}>
      <CompleteAccount params={params} />
    </Suspense>
  </AuthPage>
);

export default InvitePage;
