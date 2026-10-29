'use client';

import AuthPage from '@/components/auth/AuthPage';
import { AnimatePresence, motion } from 'framer-motion';
import { CircleAlert, Eye, EyeOff, Loader2 } from 'lucide-react';
import { useState } from 'react';

const inputClass = 'block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/20 focus:outline-none';

// Allows same-site only
const safeNext = (value) => {
  if (!value?.startsWith('/')) return '/';

  const target = new URL(value, window.location.origin);
  return target.origin === window.location.origin ? `${target.pathname}${target.search}${target.hash}` : '/';
};

const LoginPage = () => {
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const onSubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);

    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: form.get('email'), password: form.get('password') })
    }).catch(() => null);
    if (response?.ok) return window.location.assign(safeNext(new URLSearchParams(window.location.search).get('next')));

    const data = await response?.json().catch(() => null);
    setError(data?.error ?? (response ? 'Something went wrong. Please try again.' : 'Could not reach the server. Check your connection and try again.'));
    setPending(false);
  };

  return (
    <AuthPage>
      <h2 className='text-2xl font-semibold text-neutral-900'>Sign in</h2>
      <p className='mt-1.5 mb-8 text-sm text-neutral-500'>Sign in with your email and password.</p>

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
          <input id='email' name='email' type='email' autoComplete='username' placeholder='name@ovol.com' required autoFocus className={inputClass} />
        </div>

        <div>
          <label htmlFor='password' className='mb-1.5 block text-sm font-medium text-neutral-700'>
            Password
          </label>
          <div className='relative'>
            <input id='password' name='password' type={showPassword ? 'text' : 'password'} autoComplete='current-password' required className={`${inputClass} pr-10`} />
            <button
              type='button'
              onClick={() => setShowPassword((current) => !current)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className='absolute inset-y-0 right-0 grid w-10 cursor-pointer place-items-center text-neutral-400 hover:text-neutral-600'>
              {showPassword ? <EyeOff className='size-4' /> : <Eye className='size-4' />}
            </button>
          </div>
        </div>

        <button
          type='submit'
          disabled={pending}
          className='flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700 focus-visible:ring-3 focus-visible:ring-brand-500/30 focus-visible:outline-none disabled:cursor-wait disabled:opacity-70'>
          {pending && <Loader2 className='size-4 animate-spin' />}
          {pending ? 'Signing in...' : 'Sign in'}
        </button>
      </form>

      <p className='mt-8 text-xs text-neutral-500'>Ask an administrator for access if you do not have an account.</p>
    </AuthPage>
  );
};

export default LoginPage;
