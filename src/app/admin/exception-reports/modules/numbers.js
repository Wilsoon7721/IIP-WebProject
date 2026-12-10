export const CURRENCY = /\b(USD|SGD|MYR|EUR|JPY|CNY|RMB)\b/;
export const UNIT = /\b(M\/?TONS?|MTS?|TNE|TONNES?|TONS?|KGS?)\b/i;

/** A plain number from text like `$ 4,750.00`, `S$950` or `12 MT`; null when unreadable */
export const toNumber = (text) => {
  const cleaned = String(text ?? '')
    .toUpperCase()
    .replace(new RegExp(`${CURRENCY.source}|${UNIT.source}|\\b(?:US|S|RM)(?=\\$|\\s*\\d)`, 'gi'), '')
    .replace(/[\s$]/g, '');
  return /^\d{1,3}(,\d{3})+(\.\d+)?$|^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned.replaceAll(',', '')) : null;
};
