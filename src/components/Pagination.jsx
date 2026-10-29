import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';

/** "1 - 50 of 120 events" with Previous/Next links; `href(page)` builds each page's URL from a 0-based page */
const Pagination = ({ page, pageSize, shown, total, noun, href }) => {
  if (!total) return null;

  const pageLink = (target, disabled, children) =>
    disabled
      ? <span className='inline-flex cursor-not-allowed items-center gap-1 rounded-lg px-3 py-2 text-sm font-medium text-neutral-300'>{children}</span>
      : (
        <Link href={href(target)} scroll={false} className='inline-flex cursor-pointer items-center gap-1 rounded-lg px-3 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'>
          {children}
        </Link>
      );

  return (
    <nav aria-label='Pagination' className='mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-neutral-500'>
      <span>
        {page * pageSize + 1} - {page * pageSize + shown} of {total} {noun}
      </span>
      <span className='flex gap-1'>
        {pageLink(
          page - 1,
          page === 0,
          <>
            <ChevronLeft className='size-4' />
            Previous
          </>
        )}
        {pageLink(
          page + 1,
          (page + 1) * pageSize >= total,
          <>
            Next
            <ChevronRight className='size-4' />
          </>
        )}
      </span>
    </nav>
  );
};

export default Pagination;
