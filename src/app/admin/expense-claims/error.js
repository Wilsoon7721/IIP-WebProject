'use client';

import ErrorState from '@/components/ErrorState';

const ClaimsError = ({ error, retry }) => (
  <ErrorState
    error={error}
    retry={retry}
    title="Expense Claims couldn't be loaded"
    message='Nothing was lost: runs, receipts and decisions already saved are kept. Try again, or go back to the list.'
    back={{ href: '/admin/expense-claims', label: 'Back to Expense Claims' }} />
);

export default ClaimsError;
