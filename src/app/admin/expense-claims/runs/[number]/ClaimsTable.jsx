'use client';

import { Badge } from '@/components/DataTable';
import { ActorName, timeFormat } from '@/components/Observatory';
import { ChevronRight, CircleAlert, CircleCheck, EyeOff, Info, TriangleAlert } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { Fragment, useState } from 'react';
import { ROUTES } from '../../RunStatus';
import { ConfirmAction, CorrectReceiptValue, FlagActions, ReceiptViewer } from './RunActions';

const FLAG_LABELS = {
  NO_RECEIPT: 'No Receipt',
  NO_CLAIM_ROW: 'No Matching Claim',
  STAFF_MISMATCH: 'Staff Mismatch',
  DATE_MISMATCH: 'Date Mismatch',
  AMOUNT_MISMATCH: 'Amount Mismatch',
  DUPLICATE_RECEIPT: 'Duplicate Receipt',
  NOT_CONVERTED: 'Not Converted to SGD',
  RATE_OFF: 'Exchange Rate Looks Wrong',
  GST_NOT_APPLICABLE: 'GST Not Applicable',
  GST_MISSING: 'Missing GST',
  GST_AMOUNT_WRONG: 'Incorrect GST Amount or Rate',
  FILENAME_UNREADABLE: 'Could Not Parse File Name',
  NEEDS_REVIEW: 'Needs Review'
};
const SEVERITY = {
  BLOCKING: { icon: CircleAlert, card: 'bg-red-50/50', iconTone: 'text-red-600', badge: ['danger', 'Mismatch'] },
  WARNING: { icon: TriangleAlert, card: 'bg-amber-50/50', iconTone: 'text-amber-600', badge: ['warning', 'Check'] },
  INFO: { icon: Info, card: 'bg-neutral-50', iconTone: 'text-neutral-400', badge: ['neutral', 'Information'] }
};
const RESOLVED = {
  ACCEPTED: { icon: CircleCheck, card: 'bg-brand-50/60', iconTone: 'text-brand-600', badge: ['brand', 'Accepted'], verb: 'Accepted' },
  IGNORED: { icon: EyeOff, card: 'bg-neutral-100/70', iconTone: 'text-neutral-500', badge: ['neutral', 'Ignored'], verb: 'Ignored' }
};
const CELL_TONES = { BLOCKING: 'bg-red-50 font-semibold text-red-700', WARNING: 'bg-amber-50 text-amber-800' };
const COLUMNS = [
  ['amount', 'report'],
  ['amount', 'receipt'],
  ['gst', 'report'],
  ['gst', 'receipt'],
  ['date', 'report'],
  ['date', 'receipt']
];

/** Claims beside their receipts. A row with problems opens to show them */
const ClaimsTable = ({ rows, runId, canApprove, canReview }) => {
  const pathname = usePathname();
  const [expanded, setExpanded] = useState({});
  const [exceptionsOnly, setExceptionsOnly] = useState(false);

  const withExceptions = rows.filter((row) => row.severity);
  const shown = exceptionsOnly ? withExceptions : rows;
  const openFlags = rows.flatMap((row) => row.flags.filter((flag) => flag.status === 'OPEN'));
  const mismatches = openFlags.filter((flag) => flag.severity === 'BLOCKING').length;
  const toCheck = openFlags.filter((flag) => flag.severity === 'WARNING').length;
  const claims = rows.filter((row) => row.ref).length;
  const extras = rows.length - claims;
  const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
  const toggle = (key) => setExpanded((current) => ({ ...current, [key]: !current[key] }));

  return (
    <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3'>
        <div>
          <h2 className='text-sm font-semibold text-neutral-900'>Claims against receipts</h2>
          <p className='text-xs text-neutral-500'>
            {`${count(rows.length, 'row')}: ${count(claims, 'claim')}${extras ? ` and ${count(extras, 'receipt')} not in the report` : ''}.`}
            {withExceptions.length > 0
              ? ` ${count(withExceptions.length, 'row')} ${withExceptions.length === 1 ? 'has' : 'have'} ${count(mismatches + toCheck, 'exception')}: ${
                count(mismatches, 'mismatch').replace('mismatchs', 'mismatches')
              } and ${toCheck} to check. Click a highlighted row to see them.`
              : ' No open exceptions.'}
          </p>
        </div>
        <button
          type='button'
          role='switch'
          aria-checked={exceptionsOnly}
          data-track='expense-claims.exceptions-only'
          onClick={() => setExceptionsOnly((current) => !current)}
          className='flex cursor-pointer items-center gap-2 text-sm text-neutral-700'>
          <span className={`flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${exceptionsOnly ? 'bg-brand-600' : 'bg-neutral-300'}`}>
            <span className={`size-4 rounded-full bg-white shadow transition-transform ${exceptionsOnly ? 'translate-x-4' : ''}`} />
          </span>
          {`Show exceptions only (${count(withExceptions.length, 'row')})`}
        </button>
      </div>
      <div className='@container overflow-x-auto'>
        <table className='w-full text-sm'>
          <thead className='border-b border-neutral-200 bg-neutral-50 text-xs font-medium tracking-wider text-neutral-500 uppercase'>
            <tr>
              <th rowSpan={2} className='px-4 py-2 text-left font-medium'>
                Claim
              </th>
              {['Amount', 'GST', 'Date'].map((label) => (
                <th key={label} colSpan={2} className='border-l border-neutral-200 px-3 pt-2 text-center font-medium'>
                  {label}
                </th>
              ))}
              <th rowSpan={2} className='border-l border-neutral-200 px-3 py-2 text-left font-medium'>
                Receipt
              </th>
            </tr>
            <tr className='text-[11px] normal-case'>
              {COLUMNS.map(([column, side], index) => (
                <th key={`${column}-${side}`} className={`px-3 pb-2 text-right font-medium capitalize ${index % 2 === 0 ? 'border-l border-neutral-200' : ''}`}>
                  {side}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className='divide-y divide-neutral-100'>
            {shown.length === 0 && (
              <tr>
                <td colSpan={8} className='px-4 py-8 text-center text-sm text-neutral-500'>
                  <CircleCheck className='mx-auto mb-1 size-5 text-brand-600' />
                  No exceptions. Every claim matches its receipt, or its differences were accepted.
                </td>
              </tr>
            )}
            {shown.map((row) => {
              const open = Boolean(expanded[row.key]) && row.flags.length > 0;
              const clickable = row.flags.length > 0;
              return (
                <Fragment key={row.key}>
                  <tr onClick={clickable ? () => toggle(row.key) : undefined} data-track={clickable ? 'expense-claims.toggle-claim' : undefined} className={`align-top ${clickable ? 'cursor-pointer hover:bg-neutral-50' : ''}`}>
                    <td className='min-w-60 px-4 py-2.5'>
                      <span className='flex items-start gap-2'>
                        {clickable
                          ? (
                            <button type='button' aria-expanded={open} aria-label={open ? 'Hide problems' : 'Show problems'} className='mt-0.5 cursor-pointer rounded text-neutral-400 hover:text-neutral-700'>
                              <ChevronRight className={`size-4 transition-transform ${open ? 'rotate-90' : ''}`} />
                            </button>
                          )
                          : <span className='size-4 shrink-0' />}
                        <span className='min-w-0'>
                          <span className='flex flex-wrap items-center gap-2'>
                            {row.ref ? <span className={`font-mono font-medium ${CELL_TONES[row.tone.ref] ? 'text-red-700' : 'text-neutral-900'}`}>{row.ref}</span> : <span className='text-xs font-medium text-amber-700'>Not in the report</span>}
                            {row.severity && <Badge tone={row.severity === 'BLOCKING' ? 'danger' : 'warning'}>{`${row.openCount} ${row.openCount === 1 ? 'exception' : 'exceptions'}`}</Badge>}
                            {!row.severity && row.resolvedCount > 0 && <Badge tone='brand'>{`${row.resolvedCount} resolved`}</Badge>}
                          </span>
                          {row.detail && <span className='block text-xs text-neutral-500'>{row.detail}</span>}
                        </span>
                      </span>
                    </td>
                    {COLUMNS.map(([column, side]) => (
                      <td key={`${column}-${side}`} className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${CELL_TONES[row.tone[column]] ?? 'text-neutral-700'}`}>
                        {row.cells[column][side] ?? <span className='text-neutral-300'>-</span>}
                      </td>
                    ))}
                    <td className={`border-l border-neutral-100 px-3 py-2.5 ${CELL_TONES[row.tone.receipt] ?? ''}`}>
                      {row.receipt
                        ? (
                          <span onClick={(event) => event.stopPropagation()} className='flex cursor-default flex-wrap items-center gap-1.5'>
                            <span className='block w-full max-w-64 truncate font-mono text-xs font-normal text-neutral-700' title={row.receipt.file_name}>
                              {row.receipt.file_name}
                            </span>
                            {row.receipt.route && <Badge tone={ROUTES[row.receipt.route][1]}>{ROUTES[row.receipt.route][0]}</Badge>}
                            <ReceiptViewer receipt={row.receipt} />
                            {canReview && row.receipt.route !== 'textract' && (
                              <ConfirmAction
                                url={`/api/claims/receipts/${row.receipt.id}/read`}
                                label='Read with Textract'
                                title='Read with Textract?'
                                icon='scan'
                                track='expense-claims.reread'
                                small
                                task={{
                                  scope: `claims.reread:${row.receipt.id}`,
                                  title: `Reading ${row.receipt.file_name} with Textract`,
                                  href: pathname,
                                  poll: `/api/claims/receipts/${row.receipt.id}/read?bar=1`,
                                  doneAction: 'Open the run'
                                }}>
                                This receipt was read for free from its PDF text. Reading it with Textract is a paid reading, for when the PDF text looks wrong. It carries on if you leave this page. Then check the run again.
                              </ConfirmAction>
                            )}
                          </span>
                        )
                        : <span className='text-xs font-medium text-red-700'>No receipt</span>}
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={8} className='p-0'>
                        <ul className='divide-y divide-neutral-100'>
                          {row.flags.map((flag) => {
                            const { icon: Icon, card, iconTone, badge, verb } = RESOLVED[flag.status] ?? SEVERITY[flag.severity];
                            return (
                              <li key={flag.id} className={card}>
                                <div className='sticky left-0 w-[100cqw] px-4 py-3 sm:pl-10'>
                                  <div className='flex flex-wrap items-center gap-2'>
                                    <Icon className={`size-4 shrink-0 ${iconTone}`} />
                                    <span className='font-medium text-neutral-900'>{FLAG_LABELS[flag.type] ?? flag.type}</span>
                                    <Badge tone={badge[0]}>{badge[1]}</Badge>
                                    {canApprove && (
                                      <span className='ml-auto'>
                                        <FlagActions flag={{ id: flag.id, status: flag.status, message: flag.message }} label={FLAG_LABELS[flag.type] ?? flag.type} />
                                      </span>
                                    )}
                                  </div>
                                  <p className='mt-1 text-sm text-neutral-700'>{flag.message}</p>
                                  {(flag.expected || flag.actual) && (
                                    <p className='mt-1.5 flex flex-wrap gap-x-6 gap-y-1 text-sm'>
                                      {[
                                        ['Expected', flag.expected],
                                        ['Found', flag.actual]
                                      ]
                                        .filter(([, value]) => value)
                                        .map(([term, value]) => (
                                          <span key={term}>
                                            <span className='text-xs text-neutral-500'>{`${term} `}</span>
                                            <span className='font-medium break-words text-neutral-900'>{value}</span>
                                          </span>
                                        ))}
                                    </p>
                                  )}
                                  {canReview && flag.values.length > 0 && (
                                    <div className='mt-2 space-y-1.5'>
                                      {flag.values.filter((value) => value.doubt || value.corrected).map((value) => (
                                        <p key={value.field} className='text-xs text-neutral-600'>
                                          {value.corrected
                                            ? `The ${value.label} was corrected by hand to ${value.current}.`
                                            : value.doubt.read
                                            ? `The ${value.label} was hard to read: Textract read "${value.doubt.read}" (${Math.round(value.doubt.confidence)}% sure).`
                                            : `The ${value.label} couldn't be read.`}
                                        </p>
                                      ))}
                                      <div className='flex flex-wrap items-start gap-x-3 gap-y-1.5'>
                                        {flag.values.map((value) => (
                                          <CorrectReceiptValue
                                            key={value.field}
                                            runId={runId}
                                            receiptId={flag.receiptId}
                                            field={value.field}
                                            label={value.label}
                                            current={value.current}
                                            prompt={Boolean(value.doubt) && !value.doubt.read} />
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                  {flag.resolution_note && (
                                    <p className='mt-1.5 text-xs text-neutral-500'>
                                      {verb} by <ActorName name={flag.resolver_name} id={flag.resolved_by} />
                                      {flag.resolved_at && ` on ${timeFormat.format(new Date(flag.resolved_at))}`}: {flag.resolution_note}
                                    </p>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

export default ClaimsTable;
