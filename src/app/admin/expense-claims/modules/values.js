const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH = `(${MONTHS.join('|')})[A-Z]*\\.?`;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

export const round2 = (value) => Math.round(value * 100) / 100;
export const money = (value, currency = 'SGD') => (value == null ? '-' : `${currency} ${Number(value).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Returns a money amount from text such as "S$1,234.50" or "(12.00)" */
export const toAmount = (text) => {
  const cleaned = String(text ?? '').toUpperCase().replace(/[A-Z$€£¥\s]/g, '');
  // A minus only leads, and brackets wrap the whole amount, so "12-34" isn't read as 1234
  const match = cleaned.match(/^(-?)(\(?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\)?)$/);
  if (!match || match[2] !== (match[4] && '(') || (match[1] && match[2])) return null;

  return round2(Number(match[3].replaceAll(',', '')) * (match[1] || match[2] ? -1 : 1));
};

const isoDate = (year, month, day) => {
  const full = year < 100 ? 2000 + year : year;
  const date = new Date(Date.UTC(full, month - 1, day));
  if (date.getUTCFullYear() !== full || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || full < 2000 || full > 2100) return null;

  return date.toISOString().slice(0, 10);
};

/** The first date in text as YYYY-MM-DD */
export const findDate = (text) => {
  const upper = String(text ?? '').toUpperCase();
  const iso = upper.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const numeric = upper.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/);
  if (numeric) {
    const [a, b, year] = numeric.slice(1).map(Number);
    return a > 12 || b <= 12 ? isoDate(year, b, a) : isoDate(year, a, b);
  }

  const dayFirst = upper.match(new RegExp(`\\b(\\d{1,2})(?:ST|ND|RD|TH)?[\\s-]+${MONTH}[\\s,-]+(\\d{4})\\b`));
  if (dayFirst) return isoDate(Number(dayFirst[3]), MONTHS.indexOf(dayFirst[2]) + 1, Number(dayFirst[1]));

  const monthFirst = upper.match(new RegExp(`\\b${MONTH}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`));
  if (monthFirst) return isoDate(Number(monthFirst[3]), MONTHS.indexOf(monthFirst[1]) + 1, Number(monthFirst[2]));

  return null;
};

/** Whether the date `findDate` reads from text could be day and month either way round, such as 03/04/2026 */
export const dateIsAmbiguous = (text) => {
  const upper = String(text ?? '').toUpperCase();
  if (/\b20\d{2}-\d{1,2}-\d{1,2}\b/.test(upper)) return false;

  const [a, b] = (upper.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](?:\d{4}|\d{2})\b/) ?? []).slice(1).map(Number);
  return Boolean(a && b) && a <= 12 && b <= 12 && a !== b;
};

/** A spreadsheet date: an Excel serial or any date */
export const sheetDate = (value) => {
  const text = String(value ?? '').trim();
  if (/^\d{5}(\.\d+)?$/.test(text)) return new Date(EXCEL_EPOCH + Math.floor(Number(text)) * 86_400_000).toISOString().slice(0, 10);

  return findDate(text);
};

/** Equal dates, or day and month swapped when `ambiguous` says the first was read from such a date */
export const sameDate = (a, b, ambiguous = false) => a === b || (ambiguous && Boolean(a && b) && a.slice(0, 4) === b.slice(0, 4) && a.slice(5, 7) === b.slice(8, 10) && a.slice(8, 10) === b.slice(5, 7));

export const displayDate = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '-');
