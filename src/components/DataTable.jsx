/** Rows as a table from `sm` up and as cards on phones; `rowClassName` styles each row, such as `relative` for a link that covers it */
const DataTable = ({ columns, rows, rowKey, empty, rowClassName = '' }) => {
  if (rows.length === 0) return <div className='rounded-xl border border-dashed border-neutral-300 bg-white px-6 py-12 text-center text-sm text-neutral-500'>{empty}</div>;

  return (
    <div className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
      <div className='hidden overflow-x-auto sm:block'>
        <table className='w-full text-left text-sm'>
          <thead className='border-b border-neutral-200 bg-neutral-50 text-xs font-medium uppercase tracking-wider text-neutral-500'>
            <tr>
              {columns.map((column) => (
                <th key={column.label} scope='col' className={`px-4 py-3 font-medium ${column.className ?? ''}`}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className='divide-y divide-neutral-100'>
            {rows.map((row) => (
              <tr key={rowKey(row)} className={`hover:bg-neutral-50 ${rowClassName}`}>
                {columns.map((column) => (
                  <td key={column.label} className={`px-4 py-3 align-top text-neutral-700 ${column.className ?? ''}`}>
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className='divide-y divide-neutral-100 sm:hidden'>
        {rows.map((row) => (
          <li key={rowKey(row)} className={`space-y-2 px-4 py-3 text-sm ${rowClassName}`}>
            {columns.map((column, index) => (
              <div key={column.label} className={index === 0 ? 'font-medium text-neutral-900' : 'flex items-start justify-between gap-4'}>
                {index > 0 && <span className='shrink-0 text-xs text-neutral-500'>{column.label}</span>}
                <span className={index === 0 ? '' : 'text-right text-neutral-700'}>{column.render(row)}</span>
              </div>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
};

export const DataTableSkeleton = ({ rows = 5 }) => {
  return (
    <div className='animate-pulse overflow-hidden rounded-xl border border-neutral-200 bg-white'>
      <div className='h-11 border-b border-neutral-200 bg-neutral-50' />
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className='flex items-center gap-4 border-b border-neutral-100 px-4 py-4 last:border-0'>
          <div className='h-3 w-1/3 rounded bg-neutral-200' />
          <div className='h-3 w-1/5 rounded bg-neutral-100' />
          <div className='ml-auto h-3 w-16 rounded bg-neutral-100' />
        </div>
      ))}
    </div>
  );
};

export const Badge = ({ children, tone = 'neutral', className }) => {
  const tones = {
    neutral: 'bg-neutral-100 text-neutral-700 ring-neutral-200',
    brand: 'bg-brand-50 text-brand-700 ring-brand-200',
    warning: 'bg-amber-50 text-amber-800 ring-amber-200',
    danger: 'bg-red-50 text-red-700 ring-red-200'
  };
  return <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${tones[tone]} ${className ?? ''}`}>{children}</span>;
};

export const BadgeList = ({ items, empty = '—', highlightFirst = false }) => {
  if (items.length === 0) return <span className='text-neutral-400'>{empty}</span>;

  return (
    <span className='inline-flex flex-wrap justify-end gap-1 sm:justify-start'>
      {items.map((item, index) => (
        <Badge key={item} tone={highlightFirst && index === 0 ? 'brand' : 'neutral'}>
          {item}
        </Badge>
      ))}
    </span>
  );
};

export default DataTable;
