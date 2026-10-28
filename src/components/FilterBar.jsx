'use client';

import { Button, INPUT } from '@/components/Dialog';
import { LoaderCircle, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';

/** Search box plus `selects` ({ key, label, options: [[value, text]] }), all kept in `path`'s query string */
const FilterBar = ({ path, filters, defaults, placeholder, selects }) => {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [current, setCurrent] = useState(filters);
  const [requested, setRequested] = useState([JSON.stringify(filters)]);
  const [query, setQuery] = useState(filters.q);
  const debounce = useRef(null);

  if (!requested.includes(JSON.stringify(filters))) {
    setRequested([JSON.stringify(filters)]);
    setCurrent(filters);
    setQuery(filters.q);
  }

  const apply = (changes) => {
    const next = { ...current, ...changes };
    setCurrent(next);
    setRequested((list) => [...list.slice(-9), JSON.stringify(next)]);
    const params = new URLSearchParams(Object.entries(next).filter(([key, value]) => value && value !== defaults[key]));
    startTransition(() => router.replace(params.size ? `${path}?${params}` : path, { scroll: false }));
  };

  useEffect(() => () => clearTimeout(debounce.current), []);

  const filtered = Object.entries(defaults).some(([key, value]) => current[key] !== value);

  return (
    <div className='mb-4 space-y-3 rounded-xl border border-neutral-200 bg-white p-4'>
      <form
        className='relative'
        onSubmit={(event) => {
          event.preventDefault();
          clearTimeout(debounce.current);
          apply({ q: query.trim() });
        }}>
        <Search className='pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400' />
        <input
          type='search'
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            clearTimeout(debounce.current);
            debounce.current = setTimeout(() => apply({ q: value.trim() }), 400);
          }}
          placeholder={placeholder}
          className={`${INPUT} pr-9 pl-9`} />
        {pending && <LoaderCircle className='absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-neutral-400' />}
      </form>
      <div style={{ '--filter-columns': `repeat(${selects.length}, minmax(0, 1fr)) auto` }} className='grid grid-cols-2 gap-3 xl:grid-cols-(--filter-columns) xl:items-end'>
        {selects.map(({ key, label, options }) => (
          <label key={key} className='flex min-w-0 flex-col gap-1 text-xs font-medium text-neutral-600'>
            {label}
            <select value={current[key]} onChange={(event) => apply({ [key]: event.target.value })} className={`${INPUT} cursor-pointer`}>
              {options.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        ))}
        <Button
          tone='ghost'
          className={selects.length % 2 ? 'xl:col-span-1' : 'col-span-2 xl:col-span-1'}
          disabled={!filtered}
          onClick={() => {
            setQuery('');
            apply(defaults);
          }}>
          <X className='size-4' />
          Clear
        </Button>
      </div>
    </div>
  );
};

export default FilterBar;
