'use client';

import { CircleCheck } from 'lucide-react';
import { useState } from 'react';

/** The line tally with a switch that hides the lines that already tally */
const TallySection = ({ flagged, tallied, unchecked = null, flaggedCount, empty, checked = true, comparedScope = 'across the documents' }) => {
  const [exceptionsOnly, setExceptionsOnly] = useState(false);

  return (
    <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3'>
        <h2 className='text-sm font-semibold text-neutral-900'>Line tally</h2>
        {!empty && checked && (
          <button
            type='button'
            role='switch'
            aria-checked={exceptionsOnly}
            data-track='exception-reports.exceptions-only'
            onClick={() => setExceptionsOnly((current) => !current)}
            className='flex cursor-pointer items-center gap-2 text-sm text-neutral-700'>
            <span className={`flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${exceptionsOnly ? 'bg-brand-600' : 'bg-neutral-300'}`}>
              <span className={`size-4 rounded-full bg-white shadow transition-transform ${exceptionsOnly ? 'translate-x-4' : ''}`} />
            </span>
            {`Show exceptions only (${flaggedCount} ${flaggedCount === 1 ? 'line' : 'lines'})`}
          </button>
        )}
      </div>
      {empty && <p className='px-4 py-8 text-center text-sm text-neutral-500'>No lines yet.</p>}
      {unchecked}
      {flagged}
      <div role='status' aria-live='polite'>
        {checked && exceptionsOnly && !flagged && !empty && (
          <p className='flex items-center justify-center gap-2 px-4 py-8 text-sm text-neutral-500'>
            <CircleCheck className='size-4 text-brand-600' />
            {`No exceptions. Every line tallies ${comparedScope}.`}
          </p>
        )}
      </div>
      {!exceptionsOnly && tallied}
    </section>
  );
};

export default TallySection;
