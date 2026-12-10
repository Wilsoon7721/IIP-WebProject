'use client';

import { clearAllTasks } from '@/components/BackgroundTasks';
import { flush } from '@/components/Clickstream';
import { grants } from '@/lib/permission-nodes';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, ClipboardCheck, FileWarning, HandCoins, KeyRound, LogIn, LogOut, Menu, MousePointerClick, ReceiptText, ScrollText, ShieldCheck, ShieldUser, Users, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

const NAVIGATION = [
  {
    label: 'Purchasing',
    icon: ClipboardCheck,
    items: [{ href: '/admin/exception-reports', label: 'Exception Reports', icon: FileWarning, permission: 'reports.read' }]
  },
  {
    label: 'Finance',
    icon: HandCoins,
    items: [{ href: '/admin/expense-claims', label: 'Expense Claims', icon: ReceiptText, permission: 'claims.read' }]
  },
  {
    label: 'Administration',
    icon: ShieldUser,
    items: [
      { href: '/admin/users', label: 'All Users', icon: Users, permission: 'users.read' },
      { href: '/admin/roles', label: 'All Roles', icon: ShieldCheck, permission: 'roles.read' },
      { href: '/admin/permissions', label: 'All Permissions', icon: KeyRound, permission: 'permissions.read' },
      { href: '/admin/audit-logs', label: 'Audit Logs', icon: ScrollText, permission: 'observatory.audit_logs' },
      { href: '/admin/clickstream', label: 'Clickstream', icon: MousePointerClick, permission: 'observatory.clickstream' }
    ]
  }
];

const Brand = () => (
  <Link href='/' className='flex items-center gap-2.5'>
    <span className='grid size-8 place-items-center rounded-lg bg-brand-600 text-sm font-bold text-white'>O</span>
    <span className='leading-tight'>
      <span className='block text-sm font-semibold tracking-wide text-neutral-900'>OCR Portal</span>
      <span className='block text-xs text-neutral-500'>OVOL Singapore</span>
    </span>
  </Link>
);

/** Only the items whose permission node the user holds; categories left empty are dropped */
const Navigation = ({ permissions, pending, collapsed, onToggle, onNavigate }) => {
  const pathname = usePathname();
  const categories = NAVIGATION.map((category) => ({ ...category, items: category.items.filter((item) => permissions.some((held) => grants(held, item.permission))) })).filter((category) => category.items.length);

  if (pending)
    return (
      <nav className='flex-1 space-y-2 px-5 py-6' aria-hidden='true'>
        {[0, 1, 2].map((index) => <span key={index} className='block h-3 w-3/4 animate-pulse rounded bg-neutral-100' />)}
      </nav>
    );
  if (!categories.length) return <nav className='flex-1 px-5 py-6 text-sm text-neutral-500'>There is nothing you can access.</nav>;

  return (
    <nav className='flex-1 space-y-4 overflow-y-auto px-3 py-4'>
      {categories.map(({ label, icon: CategoryIcon, items }) => {
        const open = !collapsed[label];
        return (
          <div key={label}>
            <button type='button' onClick={() => onToggle(label)} aria-expanded={open} className='flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-100'>
              <span className='grid size-7 shrink-0 place-items-center rounded-md bg-brand-600 text-white'>
                <CategoryIcon className='size-4' />
              </span>
              <span className='flex-1 text-left'>{label}</span>
              <motion.span animate={{ rotate: open ? 0 : -90 }} transition={{ duration: 0.2 }} className='text-neutral-400'>
                <ChevronDown className='size-4' />
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {open && (
                <motion.ul
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2, ease: 'easeInOut' }}
                  className='mt-1 ml-5 space-y-0.5 overflow-hidden border-l border-neutral-200 pl-2'>
                  {items.map(({ href, label: itemLabel, icon: Icon }) => {
                    const active = pathname === href || pathname.startsWith(`${href}/`);
                    return (
                      <li key={href}>
                        <Link
                          href={href}
                          onClick={onNavigate}
                          className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${active ? 'bg-brand-50 text-brand-700' : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'}`}>
                          <Icon className={`size-4 ${active ? 'text-brand-600' : 'text-neutral-400'}`} />
                          {itemLabel}
                        </Link>
                      </li>
                    );
                  })}
                </motion.ul>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </nav>
  );
};

/** Sidebar footer for the signed-in user, or a login prompt when there is none. */
const UserCard = ({ user, pending, onNavigate }) => {
  const [copied, setCopied] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  if (pending)
    return (
      <div className='border-t border-neutral-200 p-3'>
        <div className='flex items-center gap-3 p-2' aria-hidden='true'>
          <span className='size-9 shrink-0 animate-pulse rounded-sm bg-neutral-200' />
          <span className='flex-1 space-y-1.5'>
            <span className='block h-3 w-24 animate-pulse rounded bg-neutral-200' />
            <span className='block h-2.5 w-16 animate-pulse rounded bg-neutral-100' />
          </span>
        </div>
      </div>
    );

  if (!user)
    return (
      <div className='border-t border-neutral-200 p-3'>
        <Link href='/login' onClick={onNavigate} className='group flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-neutral-100'>
          <span className='grid size-9 shrink-0 place-items-center rounded-sm bg-brand-600 text-white transition-colors group-hover:bg-brand-700'>
            <LogIn className='size-4' />
          </span>
          <span className='min-w-0 leading-tight'>
            <span className='block text-sm font-semibold text-neutral-900'>Login</span>
            <span className='block text-xs text-neutral-500 group-hover:text-neutral-700'>to access the platform</span>
          </span>
        </Link>
      </div>
    );

  return (
    <div className='border-t border-neutral-200 p-3'>
      <div data-private className='flex items-center gap-3 rounded-lg p-2'>
        <span className='grid size-9 shrink-0 place-items-center rounded-sm bg-brand-600 text-sm font-semibold text-white'>
          {user.name
            .trim()
            .split(/\s+/)
            .filter((_, index, parts) => index === 0 || index === parts.length - 1)
            .map((part) => part[0])
            .join('')
            .toUpperCase()}
        </span>
        <div className='relative min-w-0 flex-1 leading-tight'>
          <p className='truncate text-sm font-semibold text-neutral-900'>{user.name}</p>
          <button
            type='button'
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(user.email);
              } catch {
                return;
              }
              setCopied(true);
              clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(false), 2000);
            }}
            data-track='sidebar.copy-email'
            aria-label={`Copy email address ${user.email}`}
            className='group/email relative block h-4 w-full cursor-pointer overflow-hidden text-left text-xs'>
            <span className='block truncate text-neutral-500 transition-transform duration-200 group-hover/email:-translate-y-full group-focus-visible/email:-translate-y-full'>{user.primary_role?.name ?? 'No role assigned'}</span>
            <span className='absolute inset-0 block translate-y-full truncate text-brand-700 transition-transform duration-200 group-hover/email:translate-y-0 group-focus-visible/email:translate-y-0'>{user.email}</span>
          </button>
          <AnimatePresence>
            {copied && (
              <motion.span
                role='status'
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.15 }}
                className='absolute bottom-full left-0 mb-1.5 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-xs font-medium text-white'>
                Email copied to clipboard!
              </motion.span>
            )}
          </AnimatePresence>
        </div>
        <button
          type='button'
          disabled={signingOut}
          onClick={async () => {
            setSigningOut(true);
            setSignOutFailed(false);
            await Promise.race([flush(), new Promise((resolve) => setTimeout(resolve, 3000))]);
            const response = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
            if (!response?.ok) {
              setSignOutFailed(true);
              return setSigningOut(false);
            }

            clearAllTasks();
            window.location.href = '/login';
          }}
          data-track='sidebar.sign-out'
          aria-label='Sign out'
          title='Sign out'
          className='shrink-0 cursor-pointer rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 disabled:cursor-wait disabled:opacity-50'>
          <LogOut className='size-4' />
        </button>
      </div>
      {signOutFailed && (
        <p role='alert' className='mt-1.5 px-1 text-xs text-red-700'>
          Couldn't sign out. Try again.
        </p>
      )}
    </div>
  );
};

const Sidebar = ({ user = null, permissions = [], pending = false }) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState({});
  const toggleCategory = (label) => setCollapsed((current) => ({ ...current, [label]: !current[label] }));

  useEffect(() => {
    if (!drawerOpen) return;

    const onKeyDown = (event) => event.key === 'Escape' && setDrawerOpen(false);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  return (
    <>
      <aside className='fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-neutral-200 bg-white lg:flex'>
        <div className='flex h-16 items-center border-b border-neutral-200 px-5'>
          <Brand />
        </div>
        <Suspense fallback={<nav className='flex-1' />}>
          <Navigation permissions={permissions} pending={pending} collapsed={collapsed} onToggle={toggleCategory} />
        </Suspense>
        <UserCard user={user} pending={pending} />
      </aside>

      <header className='sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-neutral-200 bg-white px-4 lg:hidden'>
        <button type='button' onClick={() => setDrawerOpen(true)} aria-label='Open navigation' className='-ml-1 cursor-pointer rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100'>
          <Menu className='size-5' />
        </button>
        <Brand />
      </header>

      <AnimatePresence>
        {drawerOpen && (
          <div className='fixed inset-0 z-40 lg:hidden'>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setDrawerOpen(false)} className='absolute inset-0 cursor-pointer bg-neutral-900/40' />
            <motion.aside initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }} transition={{ type: 'tween', duration: 0.25, ease: 'easeOut' }} role='dialog' className='absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-white'>
              <div className='flex h-14 items-center justify-between border-b border-neutral-200 px-4'>
                <Brand />
                <button type='button' onClick={() => setDrawerOpen(false)} aria-label='Close navigation' className='cursor-pointer rounded-md p-1.5 text-neutral-500 hover:bg-neutral-100'>
                  <X className='size-5' />
                </button>
              </div>
              <Suspense fallback={<nav className='flex-1' />}>
                <Navigation permissions={permissions} pending={pending} collapsed={collapsed} onToggle={toggleCategory} onNavigate={() => setDrawerOpen(false)} />
              </Suspense>
              <UserCard user={user} pending={pending} onNavigate={() => setDrawerOpen(false)} />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};

export default Sidebar;
