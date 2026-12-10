import { dateIsAmbiguous, findDate, round2, toAmount } from './values';

const CONFIRM_BELOW = 90;
const ESCALATE_BELOW = 60;
const AMOUNT = /(?:S\$|US\$|RM|SGD|USD|MYR|EUR|GBP|JPY|CNY|RMB|[$€£¥])?\s?-?\(?\d{1,3}(?:,\d{3})*\.\d{2}\)?(?!\d)|(?<![\d,.])-?\(?\d+\.\d{2}\)?(?!\d)/gi;
const TOTAL = /\b(GRAND\s*TOTAL|TOTAL\s*(AMOUNT|PAID|DUE|PAYABLE|CHARGED|\(?SGD\)?|\(?USD\)?)?|AMOUNT\s*(PAID|DUE|PAYABLE|CHARGED)|NETT?\s*(TOTAL|AMOUNT)|BALANCE\s*DUE|YOU\s*PAID|TOTAL\s*FARE|FARE\s*PAID)\b/i;
const NOT_TOTAL = /SUB\s*-?\s*TOTAL|TOTAL\s*(SAVINGS?|DISCOUNTS?|QTY|QUANTITY|ITEMS?|EXCL|BEFORE|TAX|GST|VAT)|BEFORE\s*(GST|TAX)|EXCL(UDING|\.)?\s*(GST|TAX|VAT)|NO\.?\s*OF\s*ITEMS/i;
const SUBTOTAL = /SUB\s*-?\s*TOTAL/i;
const TAX = /\b(GST|VAT|SALES\s*TAX|TAX)\b/i;
const NOT_TAX_AMOUNT = /(GST|TAX|VAT)\s*(REG|ID\b|NO\b|NUMBER|INVOICE)|REGISTRATION|EXCL(UDING|\.)?\s*(GST|TAX|VAT)|BEFORE\s*(GST|TAX)/i;
const GST_NUMBER = /(?:GST\s*(?:REG(?:ISTRATION)?\.?\s*)?(?:NO|NUMBER|#|ID)?|TAX\s*REG(?:ISTRATION)?\.?\s*(?:NO|NUMBER)?)\s*[:.]?\s*([A-Z0-9][A-Z0-9-]{7,13})/i;
const UEN = /\b(?:UEN|CO\.?\s*REG(?:ISTRATION)?\.?\s*(?:NO)?|COMPANY\s*REG(?:ISTRATION)?\.?\s*(?:NO)?)\s*[:.]?\s*([A-Z0-9][A-Z0-9-]{7,13})/i;
const SG_TAX_ID = /^(M[0-9A-Z]\d{7}[0-9A-Z]|\d{8,9}[A-Z]|[RST]\d{2}[A-Z]{2}\d{4}[A-Z])$/;
const CURRENCIES = [
  ['USD', /\bUSD\b|US\$/],
  ['MYR', /\bMYR\b|\bRM\s?\d/],
  ['EUR', /\bEUR\b|€/],
  ['GBP', /\bGBP\b|£/],
  ['JPY', /\bJPY\b|JP¥/],
  ['CNY', /\bCNY\b|\bRMB\b|CN¥|￥|¥/],
  ['AUD', /\bAUD\b|\bA\$/],
  ['HKD', /\bHKD\b|HK\$/],
  ['NZD', /\bNZD\b|NZ\$/],
  ['TWD', /\bTWD\b|NT\$/],
  ['THB', /\bTHB\b|฿/],
  ['INR', /\bINR\b|₹/],
  ['KRW', /\bKRW\b|₩/],
  ['PHP', /\bPHP\s?\d|₱/],
  ['VND', /\bVND\b|₫/],
  // Other ISO codes printed as such; a rate that can't be found is raised on the claim
  ...['IDR', 'CAD', 'CHF', 'SEK', 'NOK', 'DKK', 'AED', 'SAR', 'BND', 'QAR', 'TRY', 'ZAR', 'BRL', 'MXN', 'PLN', 'CZK', 'HUF', 'ILS'].map((code) => [code, new RegExp(`\\b${code}\\b`)]),
  ['SGD', /\bSGD\b|S\$/]
];
const NOT_VENDOR = /RECEIPT|INVOICE|\bTAX\b|\bDATE\b|\bTEL\b|PHONE|WWW\.|@|HTTPS?:|^[\W\d]*$|THANK|WELCOME|ORDER|BOOKING/i;

const amountsIn = (text) => [...String(text).matchAll(AMOUNT)].map((match) => toAmount(match[0])).filter((value) => value != null);
const currencyIn = (text) => CURRENCIES.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

/** The amount on a labelled line, or the line after it when the label stands alone */
const valueNear = (lines, index) => {
  const own = amountsIn(lines[index].text);
  if (own.length) return { value: own.at(-1), line: lines[index] };

  const next = lines[index + 1];
  const following = next && next.page === lines[index].page ? amountsIn(next.text) : [];
  return following.length ? { value: following.at(-1), line: next } : null;
};

const routeField = (field, { required = true } = {}) => {
  if (field.value == null) return required ? { ...field, route: 'enter', reason: field.reason ?? "Couldn't find this on the receipt" } : { ...field, route: field.reason ? 'confirm' : 'accept' };
  if (field.reason) return { ...field, route: 'confirm' };
  if (field.confidence < CONFIRM_BELOW) return { ...field, route: 'confirm', reason: field.confidence < ESCALATE_BELOW ? 'Hard to read' : 'Low confidence in this value' };

  return { ...field, route: 'accept' };
};
const field = (id, label, found, extra = {}) => ({
  id,
  label,
  read: found?.read ?? found?.line?.text ?? '',
  value: found?.value ?? null,
  confidence: Math.round(found?.line?.confidence ?? 0),
  page: found?.line?.page ?? 1,
  polygon: found?.line?.polygon ?? null,
  ...extra
});

/** Total, date, currency and GST evidence from a receipt's text lines */
export const extractReceipt = (lines, { source, pages = 1, fileDate = null }) => {
  const clean = lines.filter((line) => line.text?.trim()).map((line) => ({ ...line, text: line.text.replace(/\s+/g, ' ').trim() }));
  const text = clean.map((line) => line.text).join('\n');

  const totals = clean.flatMap((line, index) => (TOTAL.test(line.text) && !NOT_TOTAL.test(line.text) ? [valueNear(clean, index)] : [])).filter(Boolean);
  const largest = clean.flatMap((line) => amountsIn(line.text).map((value) => ({ value, line }))).toSorted((a, b) => b.value - a.value)[0];
  const total = totals.toSorted((a, b) => b.value - a.value)[0] ?? (largest && { ...largest, reason: 'No total was labelled, so this is the largest amount' });

  const dateLine = clean.find((line) => /\bDATE\b|\bDATED\b|ISSUED/i.test(line.text) && findDate(line.text)) ?? clean.find((line) => findDate(line.text));
  const date = dateLine && { value: findDate(dateLine.text), line: dateLine };

  const totalCurrency = total ? currencyIn(total.line.text) : null;
  const found = CURRENCIES.map(([code, pattern]) => [code, clean.filter((line) => pattern.test(line.text)).length]).filter(([, count]) => count);
  const currencyCode = totalCurrency ?? found.toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? 'SGD';
  const mixed = !totalCurrency && found.length > 1;
  const currencyLine = clean.find((line) => currencyIn(line.text) === currencyCode) ?? total?.line;

  // "TOTAL INCL GST" is the total, so a total line never counts as the tax amount
  const isTotal = (line) => TOTAL.test(line.text) && !NOT_TOTAL.test(line.text);
  const taxIndex = clean.findLastIndex((line) => TAX.test(line.text) && !NOT_TAX_AMOUNT.test(line.text) && !isTotal(line) && valueNear(clean, clean.indexOf(line)));
  const taxFound = taxIndex === -1 ? null : valueNear(clean, taxIndex);
  const tax = taxFound && !(total && taxFound.line === total.line) ? taxFound : null;
  const taxLine = taxIndex === -1 ? '' : clean[taxIndex].text;
  const taxKind = !taxLine ? null : /\bGST\b/i.test(taxLine) ? 'GST' : /\bVAT\b/i.test(taxLine) ? 'VAT' : 'TAX';
  const rate = taxLine.match(/(\d{1,2}(?:\.\d+)?)\s*%/)?.[1];
  const inclusive = /INCL(USIVE|\.|UDED|UDING)?\b|INCLUSIVE\s*OF/i.test(taxLine) || Boolean(total && /INCL[A-Z.]*\s*(OF\s*)?(GST|TAX)/i.test(total.line.text)) || /(PRICES?|AMOUNTS?|ALL)[^.]*INCL(USIVE|UDE)?[^.]*\b(GST|TAX)/i.test(text);
  const taxId = (raw) => [raw, raw.slice(0, 2) + raw.slice(2).replaceAll('O', '0')].find((id) => SG_TAX_ID.test(id));
  const idOf = (pattern) => clean.map((line) => line.text.toUpperCase().replaceAll('©', '0').match(pattern)?.[1]?.replaceAll('-', '')).map((id) => id && taxId(id)).find(Boolean) ?? null;
  const gstNumber = idOf(GST_NUMBER);
  const vendor = clean.slice(0, 8).find((line) => /[A-Z]{3}/i.test(line.text) && !NOT_VENDOR.test(line.text) && !amountsIn(line.text).length)?.text.slice(0, 120) ?? null;
  const yen = /¥/.test(text) && !/\b(JPY|CNY|RMB)\b/i.test(text);

  const near = (a, b) => Math.abs(a - b) <= 0.01;
  const totalIndex = total ? clean.indexOf(total.line) : 0;
  const subtotal = clean.findIndex((line) => SUBTOTAL.test(line.text));
  const subtotalValue = subtotal === -1 ? null : valueNear(clean, subtotal)?.value;
  const itemSum = round2(clean.slice(0, totalIndex).filter((line) => !SUBTOTAL.test(line.text) && !TAX.test(line.text) && !TOTAL.test(line.text) && !findDate(line.text)).reduce((sum, line) => sum + (amountsIn(line.text).at(-1) ?? 0), 0));
  const addsUp = Boolean(total && !total.reason)
    && [itemSum, itemSum + (tax?.value ?? 0), subtotalValue != null && subtotalValue + (inclusive ? 0 : (tax?.value ?? 0))].some((sum) => sum && near(sum, total.value));
  const corroborate = (found, ok) => (found && ok ? { ...found, line: { ...found.line, confidence: Math.max(found.line.confidence ?? 0, 95) } } : found);
  const explicitCurrency = Boolean(totalCurrency) || found.length === 1;

  let taxReason;
  if (tax && total) {
    const share = (r) => (inclusive ? (total.value * r) / (100 + r) : (total.value - tax.value) * (r / 100));
    const expected = rate ? round2(share(Number(rate))) : null;
    if (expected != null && Math.abs(expected - tax.value) > Math.max(0.02, total.value * 0.002)) taxReason = `${rate}% of the amount would be ${expected.toFixed(2)}`;
  }
  if (!tax && gstNumber) taxReason = 'A GST number is printed but no GST amount was found';

  const fields = [
    routeField(field('total', 'Total paid', corroborate(total, addsUp), { reason: total?.reason, checked: addsUp ? 'Adds up from the lines above it' : undefined })),
    routeField(
      field('date', 'Receipt date', corroborate(date && { ...date, read: date.line.text }, date?.value === fileDate), {
        checked: date?.value && date.value === fileDate ? 'Matches the date in the file name' : undefined,
        ambiguous: Boolean(date) && dateIsAmbiguous(date.line.text)
      })
    ),
    routeField(
      field('currency', 'Currency', { value: currencyCode, line: { ...currencyLine, confidence: explicitCurrency ? 99 : 0 }, read: currencyLine?.text ?? currencyCode }, {
        reason: mixed
          ? `More than one currency appears (${found.map(([code]) => code).join(', ')})`
          : yen
          ? '¥ is used for both yen and yuan'
          : explicitCurrency
          ? undefined
          : 'No currency is printed, so SGD is assumed'
      }),
      { required: false }
    ),
    routeField(field('gst', taxKind && taxKind !== 'GST' ? `${taxKind} amount` : 'GST amount', corroborate(tax, addsUp && !taxReason), { reason: taxReason }), { required: false })
  ];

  return {
    source,
    pages,
    vendor,
    taxKind,
    gstRate: rate ? Number(rate) : null,
    gstInclusive: Boolean(tax && inclusive),
    gstNumber,
    uen: idOf(UEN),
    fields,
    lines: clean.slice(0, 300).map((line) => line.text.slice(0, 300))
  };
};

/** Whether a free reading is too weak to trust, so paid OCR is worth it */
export const needsPaidRead = (reading) => {
  const of = (id) => reading.fields.find((item) => item.id === id);
  // A total guessed as the largest amount is worth a paid read even when the text itself is clear
  return ['total', 'date'].some((id) => of(id)?.value == null || of(id).confidence < ESCALATE_BELOW) || Boolean(of('total')?.reason);
};

/** A reading's values with a reviewer's corrections applied */
export const valuesOf = (reading, corrections = {}) => {
  const of = (id) => (id in corrections ? corrections[id] : reading?.fields?.find((item) => item.id === id)?.value ?? null);
  const gst = of('gst');
  return {
    total: of('total') == null ? null : Number(of('total')),
    date: of('date') || null,
    currency: of('currency') || 'SGD',
    gst: gst == null || gst === '' ? null : Number(gst),
    dateAmbiguous: !('date' in corrections) && Boolean(reading?.fields?.find((item) => item.id === 'date')?.ambiguous),
    taxKind: 'gst' in corrections && Number(corrections.gst) > 0 ? 'GST' : (reading?.taxKind ?? null),
    gstRate: reading?.gstRate ?? null,
    gstInclusive: reading?.gstInclusive ?? false,
    gstNumber: reading?.gstNumber ?? null,
    vendor: reading?.vendor ?? null
  };
};
