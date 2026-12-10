'use client';

import ErrorState from '@/components/ErrorState';

const AppError = ({ error, retry }) => <ErrorState error={error} retry={retry} />;

export default AppError;
