import { money, round2, sameDate } from './values';

const NOT_TAXABLE = { ZERO_RATED: 'zero-rated', EXEMPT: 'exempt', OUT_OF_SCOPE: 'out of scope' };
const CENT = 0.01;

/** Singapore GST rate on a date */
export const gstRateOn = (date) => (!date || date >= '2024-01-01' ? 9 : date >= '2023-01-01' ? 8 : 7);

/** The Finance rule for a claim: a vendor pattern beats a claim code */
export const ruleFor = (rules, { claimCode, vendor, item }) => {
  const haystack = `${vendor ?? ''} ${item ?? ''}`.toLowerCase();
  return rules.find((rule) => rule.vendor_pattern && haystack.includes(rule.vendor_pattern.toLowerCase()) && (!rule.claim_code || rule.claim_code === claimCode))
    ?? rules.find((rule) => !rule.vendor_pattern && rule.claim_code && rule.claim_code === claimCode)
    ?? null;
};

/** GST flags for one claim row against its receipt's evidence */
const checkGst = (item, receipt, rule, flag) => {
  const claimed = Number(item.gst_amount ?? 0);
  const shown = receipt.taxKind === 'GST' && receipt.gst > 0 ? receipt.gst : null;
  const expectedRate = gstRateOn(receipt.date ?? item.receipt_date);
  const notTaxable = rule && NOT_TAXABLE[rule.treatment];

  if (claimed > 0) {
    if (notTaxable)
      return flag('GST_NOT_APPLICABLE', 'BLOCKING', { field: 'gst', expected: money(0), actual: money(claimed), message: `GST was claimed on ${item.claim_code ?? 'this claim'}, which Finance marks as ${notTaxable}. ${rule.note ?? ''}`.trim() });
    if (receipt.currency !== 'SGD' && !receipt.gstNumber)
      return flag('GST_NOT_APPLICABLE', 'BLOCKING', { field: 'gst', expected: money(0), actual: money(claimed), message: `The receipt is in ${receipt.currency} from a supplier with no Singapore GST number, so no GST can be claimed.` });
    if (receipt.taxKind && receipt.taxKind !== 'GST') return flag('GST_NOT_APPLICABLE', 'BLOCKING', { field: 'gst', expected: money(0), actual: money(claimed), message: `The receipt shows ${receipt.taxKind}, not Singapore GST.` });
    if (shown == null) return flag('GST_NOT_APPLICABLE', 'BLOCKING', { field: 'gst', expected: money(0), actual: money(claimed), message: 'GST was claimed but the receipt shows no GST.' });

    if (Math.abs(claimed - shown) > CENT) flag('GST_AMOUNT_WRONG', 'BLOCKING', { field: 'gst', expected: money(shown), actual: money(claimed), message: `The GST claimed doesn't match the GST on the receipt.` });
    if (receipt.gstRate && receipt.gstRate !== expectedRate)
      flag('GST_AMOUNT_WRONG', 'BLOCKING', {
        field: 'gst_rate',
        expected: `${expectedRate}%`,
        actual: `${receipt.gstRate}%`,
        message: `The receipt charges ${receipt.gstRate}% GST, but the rate on ${receipt.date ?? 'its date'} was ${expectedRate}%.`
      });
    else if (!receipt.gstRate && receipt.total) {
      const implied = (claimed / (receipt.total - claimed)) * 100;
      const near = [7, 8, 9].find((rate) => Math.abs(implied - rate) < 0.15);
      if (near && near !== expectedRate)
        flag('GST_AMOUNT_WRONG', 'BLOCKING', { field: 'gst_rate', expected: `${expectedRate}%`, actual: `${near}%`, message: `The GST claimed works out to ${near}%, but the rate on ${receipt.date ?? 'its date'} was ${expectedRate}%.` });
    }
    if (!receipt.gstNumber) flag('NEEDS_REVIEW', 'WARNING', { field: 'gst_number', message: 'GST was claimed, but no GST registration number was found on the receipt. Input tax needs a tax invoice from a GST-registered supplier.' });
    if (rule?.treatment === 'PARTLY') flag('NEEDS_REVIEW', 'WARNING', { field: 'gst', actual: money(claimed), message: `Finance marks ${item.claim_code} as partly taxable. ${rule.note ?? ''}`.trim() });

    return;
  }

  if (shown != null && !notTaxable && receipt.currency === 'SGD') flag('GST_MISSING', 'WARNING', { field: 'gst', expected: money(shown), actual: money(0), message: "The receipt shows GST that wasn't claimed, so input tax may be lost." });
};

/** Every flag for a run: rows paired to receipts, then amount, currency, GST and duplicate checks */
export const checkRun = ({ items, receipts, rules, tolerancePct, rates, earlier }) => {
  const flags = [];
  const flagFor = (item, receipt) => (type, severity, details) =>
    flags.push({ type, severity, claim_item_id: item?.id ?? null, receipt_id: receipt?.id ?? null, claim_ref: item?.claim_ref ?? receipt?.claim_ref ?? null, field: null, expected: null, actual: null, ...details });
  const byItem = new Map(receipts.filter((receipt) => receipt.claim_item_id).map((receipt) => [receipt.claim_item_id, receipt]));

  for (const item of items) {
    const receipt = byItem.get(item.id);
    const flag = flagFor(item, receipt);
    if (!receipt) {
      flag('NO_RECEIPT', 'BLOCKING', { expected: item.attachment_name ?? `A receipt named ${item.claim_ref}_${item.staff_id ?? '...'}_...`, message: `No receipt was uploaded for claim ${item.claim_ref}.` });
      continue;
    }

    if (receipt.staff_id && item.staff_id && receipt.staff_id !== item.staff_id)
      flag('STAFF_MISMATCH', 'BLOCKING', { field: 'staff_id', expected: item.staff_id, actual: receipt.staff_id, message: `The receipt's file name names staff ${receipt.staff_id}, but the claim is for ${item.staff_id}.` });
    if (receipt.total == null) {
      flag('NEEDS_REVIEW', 'BLOCKING', { field: 'total', message: "The receipt's total couldn't be read." });
      continue;
    }

    const date = receipt.date ?? receipt.file_date;
    if (date && item.receipt_date && !sameDate(date, item.receipt_date, Boolean(receipt.date) && receipt.dateAmbiguous))
      flag('DATE_MISMATCH', 'WARNING', { field: 'receipt_date', expected: item.receipt_date, actual: date, message: "The receipt's date doesn't match the date in the report." });

    const claimed = Number(item.amount);
    if (receipt.currency !== 'SGD') {
      const rate = rates[`${date}|${receipt.currency}`];
      const converted = rate ? round2(receipt.total * rate) : null;
      if (Math.abs(claimed - receipt.total) <= CENT)
        flag('NOT_CONVERTED', 'BLOCKING', {
          field: 'amount',
          expected: converted ? money(converted) : `${money(receipt.total, receipt.currency)} in SGD`,
          actual: money(claimed),
          message: `The receipt is ${money(receipt.total, receipt.currency)} but was claimed as the same number in SGD.`
        });
      else if (converted && (Math.abs(claimed - converted) / converted) * 100 > tolerancePct)
        flag('RATE_OFF', 'WARNING', {
          field: 'amount',
          expected: money(converted),
          actual: money(claimed),
          message: `At ${rate.toFixed(4)} SGD per ${receipt.currency} on ${date}, ${money(receipt.total, receipt.currency)} is about ${money(converted)}. The claim is more than ${tolerancePct}% away.`
        });
      // The foreign total and rate date are kept as evidence, so a decision on this flag lapses if either changes
      else if (!converted)
        flag('NEEDS_REVIEW', 'WARNING', {
          field: 'amount',
          expected: `${money(receipt.total, receipt.currency)} on ${date ?? 'an unknown date'}`,
          actual: money(claimed),
          message: `No ${receipt.currency} exchange rate was found for ${date ?? 'the receipt date'} to check the conversion.`
        });
    } else if (Math.abs(claimed - receipt.total) > CENT)
      flag('AMOUNT_MISMATCH', claimed > receipt.total ? 'BLOCKING' : 'WARNING', {
        field: 'amount',
        expected: money(receipt.total),
        actual: money(claimed),
        message: claimed > receipt.total ? 'More was claimed than the receipt shows.' : 'Less was claimed than the receipt shows.'
      });

    checkGst(item, { ...receipt, date }, ruleFor(rules, { claimCode: item.claim_code, vendor: receipt.vendor, item: receipt.item_name }), flag);
  }

  for (const receipt of receipts.filter((item) => !item.claim_item_id)) {
    const flag = flagFor(null, receipt);
    if (!receipt.claim_ref)
      flag('FILENAME_UNREADABLE', 'WARNING', { actual: receipt.file_name, expected: '[CLAIM REF]_[STAFF ID]_[DD_MM_YYYY]_[ITEM]', message: "The file name doesn't follow the InfoTech pattern, so it couldn't be matched to a claim." });
    else flag('NO_CLAIM_ROW', 'WARNING', { actual: receipt.file_name, message: `No row in the report matches claim ${receipt.claim_ref}.` });
  }

  const seen = [...earlier];
  for (const receipt of receipts) {
    const flag = flagFor(items.find((item) => item.id === receipt.claim_item_id), receipt);
    const same = seen.find((other) => other.content_hash === receipt.content_hash);
    const similar = !same && receipt.total != null && seen.find((other) => other.total === receipt.total && other.date && other.date === receipt.date && other.vendor && other.vendor === receipt.vendor);
    const where = (other) => (other.run_number ? `Run #${other.run_number}` : 'this run');
    if (same) flag('DUPLICATE_RECEIPT', 'BLOCKING', { expected: 'A receipt used once', actual: `${same.file_name} in ${where(same)}`, message: `This file was already claimed as ${same.claim_ref ?? same.file_name} in ${where(same)}.` });
    else if (similar)
      flag('DUPLICATE_RECEIPT', 'WARNING', {
        actual: `${similar.file_name} in ${where(similar)}`,
        message: `A receipt from ${receipt.vendor} for the same amount on the same day was claimed as ${similar.claim_ref ?? similar.file_name} in ${where(similar)}.`
      });

    seen.push(receipt);
  }

  return flags;
};

/** Earlier acceptances carried into a re-check when the same flag comes back */
export const carryOver = (flags, previous) => {
  const used = new Set();
  const same = (a, b) => (a ?? null) === (b ?? null);
  return flags.map((flag) => {
    const index = previous.findIndex((old, at) =>
      !used.has(at) && old.status !== 'OPEN' && same(old.claim_item_id, flag.claim_item_id) && same(old.receipt_id, flag.receipt_id) && old.type === flag.type && same(old.field, flag.field)
      && same(old.expected, flag.expected) && same(old.actual, flag.actual)
    );
    if (index === -1) return { ...flag, status: 'OPEN' };

    used.add(index);
    const match = previous[index];
    return { ...flag, status: match.status, resolution_note: match.resolution_note, resolved_by: match.resolved_by, resolved_at: match.resolved_at };
  });
};
