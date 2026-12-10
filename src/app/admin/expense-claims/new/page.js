import { getUser, requirePermission } from '@/lib/permissions';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { storage } from '../modules/aws';
import NewRunForm from './NewRunForm';

export const metadata = { title: 'New Run' };

const NewRunStep = async () => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'claims.review');

  return <NewRunForm storageReady={storage.configured} />;
};

const NewRunPage = () => {
  return (
    <>
      <header className='mb-6'>
        <Link href='/admin/expense-claims' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Expense Claims
        </Link>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>New run</h1>
        <p className='mt-1 text-sm text-neutral-500'>Add an InfoTech Claim Group Detail Report and its receipts. Receipts are read for free where possible and checked against the report.</p>
      </header>
      <Suspense fallback={<div className='h-96 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <NewRunStep />
      </Suspense>
    </>
  );
};

export default NewRunPage;
