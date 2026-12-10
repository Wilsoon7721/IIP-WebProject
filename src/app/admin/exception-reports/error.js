'use client';

import ErrorState from '@/components/ErrorState';

const ReportsError = ({ error, retry }) => (
  <ErrorState error={error} retry={retry} title="Exception Reports couldn't be loaded" message='Try again, or go back to the list.' back={{ href: '/admin/exception-reports', label: 'Back to Exception Reports' }} />
);

export default ReportsError;
