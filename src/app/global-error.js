'use client';

import ErrorState from '@/components/ErrorState';
import './globals.css';

/** Replaces the root layout when it fails, so it brings its own document */
const GlobalError = ({ error, retry }) => (
  <html lang='en'>
    <body className='flex min-h-screen flex-col bg-neutral-50 font-sans antialiased'>
      <title>Something went wrong | OCR Portal</title>
      <ErrorState error={error} retry={retry} message="The portal couldn't be loaded. It may be a brief problem, so try again." />
    </body>
  </html>
);

export default GlobalError;
