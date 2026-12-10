const NAME = /^([A-Z0-9-]+)_([A-Z0-9]+)_(\d{1,2})_(\d{1,2})_(\d{4})_(.+)$/i;

const stem = (fileName) => String(fileName ?? '').replace(/\.[^.]+$/, '').trim().toUpperCase();

/** Format: `[CLAIM REF]_[STAFF ID]_[DD_MM_YYYY]_[ITEM]` */
export const parseFileName = (fileName) => {
  const match = stem(fileName).match(NAME);
  if (!match) return null;

  const [, claimRef, staffId, day, month, year, item] = match;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return { claimRef, staffId, date: Number.isNaN(Date.parse(date)) ? null : date, item: item.replaceAll('_', ' ').trim() };
};

const words = (text) => new Set(String(text ?? '').toUpperCase().split(/[^A-Z0-9]+/).filter((word) => word.length > 2));
const overlap = (a, b) => [...words(a)].filter((word) => words(b).has(word)).length;

/** Pairs report rows with receipts by attachment name then by claim ref, date and item */
export const pairReceipts = (rows, receipts) => {
  const used = new Set();
  const pairs = new Map();
  const take = (receipt, candidates) => {
    const row = candidates.find((candidate) => !used.has(candidate.key));
    if (!row) return false;

    used.add(row.key);
    pairs.set(receipt.key, row.key);
    return true;
  };

  const named = receipts.map((receipt) => ({ ...receipt, name: parseFileName(receipt.fileName) }));
  for (const receipt of named) take(receipt, rows.filter((row) => row.attachmentName && stem(row.attachmentName) === stem(receipt.fileName)));
  for (const receipt of named.filter((item) => !pairs.has(item.key) && item.name)) {
    const sameRef = rows.filter((row) => row.claimRef && row.claimRef.toUpperCase() === receipt.name.claimRef);
    const ranked = sameRef.toSorted((a, b) => Number(b.receiptDate === receipt.name.date) - Number(a.receiptDate === receipt.name.date) || overlap(b.claimName, receipt.name.item) - overlap(a.claimName, receipt.name.item));
    take(receipt, ranked);
  }

  return {
    pairs,
    named: Object.fromEntries(named.map((receipt) => [receipt.key, receipt.name])),
    missing: rows.filter((row) => !used.has(row.key)),
    extra: named.filter((receipt) => !pairs.has(receipt.key))
  };
};
