import Link from 'next/link';

const StatusPage = ({ code, icon: Icon, title, message, action = { href: '/', label: 'Return Home' } }) => {
  return (
    <section className='flex flex-1 flex-col items-center justify-center px-4 py-16 text-center'>
      <span className='grid size-14 place-items-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-brand-200 ring-inset'>
        <Icon className='size-7' />
      </span>
      <p className='mt-2 font-mono text-sm font-medium text-neutral-400'>HTTP {code}</p>
      <h1 className='mt-3 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>{title}</h1>
      <p className='mt-3 max-w-lg text-base text-neutral-500'>{message}</p>
      <Link href={action.href} className='mt-6 inline-flex cursor-pointer items-center justify-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700'>
        {action.label}
      </Link>
    </section>
  );
};

export default StatusPage;
