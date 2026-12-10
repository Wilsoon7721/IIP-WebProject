import { Badge } from '@/components/DataTable';
import { ActorName, timeFormat } from '@/components/Observatory';
import { getUser, hasPermission, requirePermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { ArrowLeft, Info } from 'lucide-react';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { gstRateOn } from '../modules/engine';
import { SETTINGS, TREATMENTS } from '../modules/rules';
import { DeleteRuleButton, RuleDialogButton, SettingButton } from './RuleActions';

export const metadata = { title: 'GST rules' };

const TREATMENT_TONES = { STANDARD: 'brand', ZERO_RATED: 'neutral', EXEMPT: 'neutral', OUT_OF_SCOPE: 'neutral', PARTLY: 'warning' };

const RuleList = async () => {
  await connection();
  const user = await getUser();
  requirePermission(user, 'claims.read');

  const sql = neon(process.env.DATABASE_URL);
  const [rules, settings, [spend]] = await Promise.all([
    sql`SELECT g.*, u.name AS updater_name FROM claims.gst_rules g LEFT JOIN auth.users u ON u.id = g.updated_by ORDER BY g.claim_code NULLS LAST, g.vendor_pattern`,
    sql`SELECT key, value::float FROM claims.settings`,
    sql`SELECT COALESCE(sum(ocr_cost_usd), 0)::float AS spent FROM claims.receipts WHERE read_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore'`
  ]);
  const canEdit = hasPermission(user, 'claims.approve');
  const valueOf = Object.fromEntries(settings.map(({ key, value }) => [key, value]));

  return (
    <>
      <div className='mb-6 flex items-start gap-3 rounded-xl border border-neutral-200 bg-white p-4 text-sm'>
        <Info className='mt-0.5 size-5 shrink-0 text-brand-600' />
        <div className='space-y-1 text-neutral-700'>
          <p>
            GST is checked against the receipt first: a claim's GST must be printed on the receipt, from a supplier with a GST number, at the rate for its date (
            {[
              ['2022-12-31', 'until 2022'],
              ['2023-06-01', 'in 2023'],
              ['2024-01-01', 'from 2024']
            ]
              .map(([date, label]) => `${gstRateOn(date)}% ${label}`)
              .join(', ')}
            ).
          </p>
          <p>These rules add what a receipt can't show, such as a claim type that never carries GST. A vendor rule wins over a claim code rule.</p>
        </div>
      </div>

      <div className='mb-6 grid gap-3 sm:grid-cols-2'>
        {Object.entries(SETTINGS).map(([key, setting]) => (
          <div key={key} className='flex items-start justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-4'>
            <div>
              <p className='text-xs font-medium text-neutral-500'>{setting.label}</p>
              <p className='mt-1 text-2xl font-semibold text-neutral-900 tabular-nums'>{setting.unit === '%' ? `${valueOf[key] ?? '-'}%` : `US$${(valueOf[key] ?? 0).toFixed(2)}`}</p>
              <p className='text-xs text-neutral-500'>{key === 'ocr_monthly_cap_usd' ? `US$${spend.spent.toFixed(2)} used this month` : 'How far a converted amount may be from the reference rate'}</p>
            </div>
            {canEdit && <SettingButton settingKey={key} value={valueOf[key] ?? 0} />}
          </div>
        ))}
      </div>

      <section className='overflow-hidden rounded-xl border border-neutral-200 bg-white'>
        <div className='flex items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3'>
          <h2 className='text-sm font-semibold text-neutral-900'>Rules</h2>
          {canEdit && <RuleDialogButton />}
        </div>
        {rules.length === 0 && <p className='px-4 py-8 text-center text-sm text-neutral-500'>No rules yet. GST is checked on the receipt's evidence alone.</p>}
        <ul className='divide-y divide-neutral-100'>
          {rules.map((rule) => (
            <li key={rule.id} className='flex flex-wrap items-start gap-3 px-4 py-3 text-sm'>
              <div className='min-w-0 flex-1'>
                <p className='flex flex-wrap items-center gap-2'>
                  {rule.claim_code && <code className='font-mono font-semibold text-neutral-900'>{rule.claim_code}</code>}
                  {rule.vendor_pattern && <span className='text-neutral-900'>{`Vendor contains "${rule.vendor_pattern}"`}</span>}
                  <Badge tone={TREATMENT_TONES[rule.treatment]}>{TREATMENTS[rule.treatment][0]}</Badge>
                </p>
                {rule.note && <p className='mt-1 text-neutral-600'>{rule.note}</p>}
                <p className='mt-1 text-xs text-neutral-400'>
                  {rule.updated_by
                    ? (
                      <>
                        Changed by <ActorName name={rule.updater_name} id={rule.updated_by} /> on {timeFormat.format(rule.updated_at)}
                      </>
                    )
                    : (
                      `Seeded on ${timeFormat.format(rule.updated_at)}`
                    )}
                </p>
              </div>
              {canEdit && (
                <span className='flex gap-1'>
                  <RuleDialogButton rule={{ id: rule.id, claim_code: rule.claim_code, vendor_pattern: rule.vendor_pattern, treatment: rule.treatment, note: rule.note }} />
                  <DeleteRuleButton rule={{ id: rule.id, claim_code: rule.claim_code, vendor_pattern: rule.vendor_pattern }} />
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
};

const GstRulesPage = () => {
  return (
    <>
      <header className='mb-6'>
        <Link href='/admin/expense-claims' className='inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900'>
          <ArrowLeft className='size-4' />
          Expense Claims
        </Link>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>GST rules</h1>
        <p className='mt-1 text-sm text-neutral-500'>How each kind of claim is treated for GST, set by Finance. Every change is kept in the audit log.</p>
      </header>
      <Suspense fallback={<div className='h-64 animate-pulse rounded-xl border border-neutral-200 bg-white' />}>
        <RuleList />
      </Suspense>
    </>
  );
};

export default GstRulesPage;
