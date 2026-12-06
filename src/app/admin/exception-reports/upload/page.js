import { getUser, requirePermission } from '@/lib/permissions';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { storage } from '../modules/aws';
import UploadForm from './UploadForm';

export const metadata = { title: 'Upload documents' };

const PO_NUMBER = /^[\w-]{1,40}$/;

const UploadStep = async ({ searchParams }) => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'reports.review');

  const { po } = await searchParams;
  return <UploadForm revisionOf={typeof po === 'string' && PO_NUMBER.test(po) ? po : null} storageReady={storage.configured} userId={user.id} />;
};

const UploadPage = ({ searchParams }) => {
  return (
    <>
      <header className='mb-6'>
        <Link href='/admin/exception-reports' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Exception Reports
        </Link>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>Upload documents</h1>
        <p className='mt-1 text-sm text-neutral-500'>Add an order's re-order report, PO and Sales Contract. They're read, standardised and checked against each other.</p>
      </header>
      <Suspense fallback={<div className='h-96 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <UploadStep searchParams={searchParams} />
      </Suspense>
    </>
  );
};

export default UploadPage;
