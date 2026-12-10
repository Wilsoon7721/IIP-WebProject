'use client';

import ErrorState from '@/components/ErrorState';

const ReportsError = ({ error, retry }) => (
  <ErrorState
    error={error}
    retry={retry}
    title="Exception Reports couldn't be loaded"
    message='Nothing was lost: uploads, checks and decisions already saved are kept. Try again, or go back to the list.'
    back={{ href: '/admin/exception-reports', label: 'Back to Exception Reports' }} />
);

export default ReportsError;
