import { UUID } from '@/app/admin/expense-claims/modules/aws';
import { carryOver, checkRun } from '@/app/admin/expense-claims/modules/engine';
import { pairReceipts } from '@/app/admin/expense-claims/modules/files';
import { valuesOf } from '@/app/admin/expense-claims/modules/receipt';
import { logAudit, startFlow } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

const SOURCE = 'frankfurter (ECB)';
const API = 'https://api.frankfurter.dev/v1';
const FX_CONCURRENCY = 4;
const FX_DEADLINE_MS = 8000;

/** SGD per unit for each date and currency, cached in claims.fx_rates; missing rates are left out */
const ratesFor = async (sql, wanted) => {
  const keys = [...new Set(wanted.filter(({ date, currency }) => date && currency && currency !== 'SGD').map(({ date, currency }) => `${date}|${currency}`))];
  if (!keys.length) return {};

  const cached = await sql`SELECT to_char(rate_date, 'YYYY-MM-DD') AS date, currency, sgd_per_unit::float AS rate FROM claims.fx_rates WHERE (to_char(rate_date, 'YYYY-MM-DD') || '|' || currency) = ANY(${keys})`;
  const rates = Object.fromEntries(cached.map(({ date, currency, rate }) => [`${date}|${currency}`, rate]));

  // A few lookups at a time under one deadline; a rate that doesn't arrive in time is raised on its claim
  const queue = keys.filter((item) => !(item in rates));
  const deadline = AbortSignal.timeout(FX_DEADLINE_MS);
  const lookUp = async () => {
    for (let key = queue.shift(); key && !deadline.aborted; key = queue.shift()) {
      const [date, currency] = key.split('|');
      const response = await fetch(`${API}/${date}?base=${currency}&symbols=SGD`, { signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]) }).catch(() => null);
      const rate = await response?.json().then((body) => body?.rates?.SGD, () => null);
      if (!response?.ok || typeof rate !== 'number') continue;

      rates[key] = rate;
      await sql`INSERT INTO claims.fx_rates (rate_date, currency, sgd_per_unit, source) VALUES (${date}, ${currency}, ${rate}, ${SOURCE}) ON CONFLICT DO NOTHING`;
    }
  };
  await Promise.all(Array.from({ length: Math.min(FX_CONCURRENCY, queue.length) }, lookUp));
  return rates;
};

const FIELD_IDS = ['total', 'date', 'currency', 'gst'];
const CHECKS = {
  total: (value) => /^\d{1,9}(\.\d{1,2})?$/.test(value),
  gst: (value) => /^\d{1,9}(\.\d{1,2})?$/.test(value),
  date: (value) => /^20\d{2}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)),
  currency: (value) => /^[A-Z]{3}$/.test(value)
};

/** Corrections in the request, kept only for known receipts and valid values */
const cleanCorrections = (input, receiptIds) => {
  if (!input || typeof input !== 'object') return {};

  return Object.fromEntries(
    Object.entries(input)
      .filter(([id]) => receiptIds.includes(id))
      .map(([id, values]) => [id, Object.fromEntries(FIELD_IDS.map((field) => [field, String(values?.[field] ?? '').trim().replaceAll(',', '')]).filter(([field, value]) => value && CHECKS[field](value)))])
  );
};

/** Pairs, checks and saves a run in one transaction, taking values as read unless corrected; returns the counts */
const runCheck = async (sql, user, runId, version, corrections = {}) => {
  const [items, receipts, rules, [settings], earlier] = await Promise.all([
    sql`SELECT id, staff_id, claim_name, claim_code, claim_ref, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, amount::float, gst_amount::float, attachment_name FROM claims.claim_items WHERE run_id = ${runId} ORDER BY row_number`,
    sql`SELECT id, file_name, content_hash, claim_ref, staff_id, to_char(file_date, 'YYYY-MM-DD') AS file_date, item_name, read_status, reading, corrections FROM claims.receipts WHERE run_id = ${runId} ORDER BY uploaded_at`,
    sql`SELECT claim_code, vendor_pattern, treatment::text, note FROM claims.gst_rules`,
    sql`SELECT COALESCE((SELECT value::float FROM claims.settings WHERE key = 'fx_tolerance_pct'), 3) AS tolerance`,
    sql`SELECT r.file_name, r.content_hash, r.claim_ref, r.reading, r.corrections, run.number AS run_number FROM claims.receipts r JOIN claims.runs run ON run.id = r.run_id WHERE r.run_id <> ${runId} AND r.uploaded_at > now() - interval '400 days'`
  ]);

  const merged = receipts.map((receipt) => ({ ...receipt, corrections: { ...receipt.corrections, ...corrections[receipt.id] } }));
  const changes = receipts.flatMap((receipt) =>
    Object.entries(corrections[receipt.id] ?? {})
      .map(([field, to]) => ({ receipt, field, from: receipt.corrections?.[field] ?? receipt.reading?.fields?.find((read) => read.id === field)?.value ?? null, to }))
      .filter(({ from, to }) => String(from ?? '') !== to)
  );

  const { pairs } = pairReceipts(
    items.map((item) => ({ key: item.id, claimRef: item.claim_ref, receiptDate: item.receipt_date, claimName: item.claim_name, attachmentName: item.attachment_name })),
    merged.map((receipt) => ({ key: receipt.id, fileName: receipt.file_name }))
  );
  const checked = merged.map((receipt) => ({ ...receipt, ...valuesOf(receipt.reading, receipt.corrections), claim_item_id: pairs.get(receipt.id) ?? null }));
  const rates = await ratesFor(sql, checked.map((receipt) => ({ date: receipt.date ?? receipt.file_date, currency: receipt.currency })));
  const history = earlier.map((receipt) => ({ ...receipt, ...valuesOf(receipt.reading, receipt.corrections ?? {}) }));
  const found = checkRun({ items, receipts: checked, rules, tolerancePct: settings.tolerance, rates, earlier: history });

  // Decisions come only from this run's latest check, so a flag reverted there stays open
  const previous = await sql`
    SELECT claim_item_id, receipt_id, type::text, field, expected, actual, status::text, resolution_note, resolved_by, resolved_at FROM claims.flags
    WHERE status <> 'OPEN' AND check_id = (SELECT id FROM claims.checks WHERE run_id = ${runId} ORDER BY ran_at DESC LIMIT 1)
  `;
  const flags = carryOver(found, previous);
  const open = flags.filter((flag) => flag.status === 'OPEN');
  const count = (severity, list = open) => list.filter((flag) => flag.severity === severity).length;
  const status = receipts.some((receipt) => receipt.read_status === 'READING') ? 'READING' : open.some((flag) => flag.severity !== 'INFO') ? 'NEEDS_REVIEW' : 'CLEARED';

  const checkId = randomUUID();
  const flow = startFlow(sql, 'claims.check', { userId: user.id, parentFlowId: user.parent_flow_id ?? null, status: 'succeeded' });
  const resource = { table: 'claims.runs', id: runId };
  const updates = checked.map((receipt) => ({ id: receipt.id, claim_item_id: receipt.claim_item_id, corrections: receipt.corrections }));
  const written = await sql.transaction([
    // Locked first; the next statement then sees anything committed meanwhile: receipts, corrections or flag decisions
    sql`SELECT 1 FROM claims.runs WHERE id = ${runId} FOR UPDATE`,
    sql`
      SELECT (CASE WHEN r.status = 'CLOSED' OR md5(concat_ws('|', r.status, r.checked_at,
        (SELECT string_agg(x.id || ':' || x.read_status || ':' || coalesce(x.read_at::text, '') || ':' || coalesce(x.corrections::text, ''), ',' ORDER BY x.id) FROM claims.receipts x WHERE x.run_id = r.id),
        (SELECT string_agg(f.id || ':' || f.status, ',' ORDER BY f.id) FROM claims.flags f WHERE f.run_id = r.id))) IS DISTINCT FROM ${version} THEN 'run changed' ELSE '0' END)::int
      FROM claims.runs r WHERE r.id = ${runId}
    `,
    flow.query,
    ...changes.map(({ receipt, field, from, to }) =>
      logAudit(sql, { flowId: flow.id, action: 'RECEIPT_VALUE_CORRECTED', userId: user.id, resource: { table: 'claims.receipts', id: receipt.id }, diff: { [field]: { from: from == null ? null : String(from), to } } })
    ),
    sql`UPDATE claims.receipts r SET claim_item_id = x.claim_item_id, corrections = x.corrections FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS x(id uuid, claim_item_id uuid, corrections jsonb) WHERE r.id = x.id`,
    sql`INSERT INTO claims.checks (id, run_id, flow_id, run_by, blocking_count, warning_count, info_count) VALUES (${checkId}, ${runId}, ${flow.id}, ${user.id}, ${count('BLOCKING', flags)}, ${count('WARNING', flags)}, ${count('INFO', flags)})`,
    sql`
      INSERT INTO claims.flags (check_id, run_id, claim_item_id, receipt_id, claim_ref, type, severity, field, expected, actual, message, status, resolution_note, resolved_by, resolved_at)
      SELECT ${checkId}, ${runId}, x.claim_item_id, x.receipt_id, x.claim_ref, x.type::claims.flag_type, x.severity::claims.flag_severity, x.field, x.expected, x.actual, x.message, x.status::claims.flag_status, x.resolution_note, x.resolved_by, x.resolved_at
      FROM jsonb_to_recordset(${
      JSON.stringify(flags)
    }::jsonb) AS x(claim_item_id uuid, receipt_id uuid, claim_ref text, type text, severity text, field text, expected text, actual text, message text, status text, resolution_note text, resolved_by uuid, resolved_at timestamptz)
    `,
    sql`UPDATE claims.runs SET status = ${status}, checked_at = now() WHERE id = ${runId}`,
    logAudit(sql, {
      flowId: flow.id,
      action: 'CLAIM_CHECK_RUN',
      userId: user.id,
      resource,
      diff: {
        status: { to: status },
        blocking: { to: count('BLOCKING') },
        warnings: { to: count('WARNING') },
        info: { to: count('INFO') },
        carried_over: { to: flags.length - open.length },
        corrected_values: { to: changes.length }
      }
    })
  ]).then(() => true, (error) => {
    if (String(error?.message).includes('run changed')) return false;

    throw error;
  });
  if (!written) return { error: 'This run changed while it was being checked. Reload the page and try again.', status: 409 };

  return { status, checked: items.length, receipts: receipts.length, blocking: count('BLOCKING'), warnings: count('WARNING'), info: count('INFO'), accepted: flags.length - open.length };
};

/** Checks the run, saving any values a reviewer corrected */
export const POST = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Run not found' }, { status: 404 });

  const user = await getUser();
  if (!hasPermission(user, 'claims.review')) return deny(user, { type: 'claims.check', permission: 'claims.review', resource: { table: 'claims.runs', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [run] = await sql`
    SELECT r.status, md5(concat_ws('|', r.status, r.checked_at,
      (SELECT string_agg(x.id || ':' || x.read_status || ':' || coalesce(x.read_at::text, '') || ':' || coalesce(x.corrections::text, ''), ',' ORDER BY x.id) FROM claims.receipts x WHERE x.run_id = r.id),
      (SELECT string_agg(f.id || ':' || f.status, ',' ORDER BY f.id) FROM claims.flags f WHERE f.run_id = r.id))) AS version,
      ARRAY(SELECT x.id::text FROM claims.receipts x WHERE x.run_id = r.id) AS receipt_ids
    FROM claims.runs r WHERE r.id = ${id}
  `;
  if (!run) return Response.json({ error: 'Run not found' }, { status: 404 });
  if (run.status === 'CLOSED') return Response.json({ error: 'This run is closed' }, { status: 409 });

  const body = await request.json().catch(() => null);
  const result = await runCheck(sql, user, id, run.version, cleanCorrections(body?.corrections, run.receipt_ids));
  if (result.error) return Response.json({ error: result.error }, { status: result.status ?? 422 });

  return Response.json(result);
};
