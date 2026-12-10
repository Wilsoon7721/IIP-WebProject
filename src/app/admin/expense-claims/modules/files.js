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
  // An attachment name pairs only when it's unique on both sides; otherwise the evidence below decides
  const attached = (row, receipt) => Boolean(row.attachmentName) && stem(row.attachmentName) === stem(receipt.fileName);
  for (const receipt of named) {
    const fits = rows.filter((row) => attached(row, receipt));
    if (fits.length === 1 && named.filter((other) => attached(fits[0], other)).length === 1) take(receipt, fits);
  }

  // Then by claim ref, strongest evidence first: date and item, date, item, neither. Only a pairing that is the one choice on both sides is made
  const sameRef = (row, receipt) => Boolean(row.claimRef && receipt.name) && row.claimRef.toUpperCase() === receipt.name.claimRef;
  const strength = (row, receipt) => (row.receiptDate && row.receiptDate === receipt.name.date ? 2 : 0) + (overlap(row.claimName, receipt.name.item) ? 1 : 0);
  for (const tier of [3, 2, 1, 0]) {
    for (let paired = true; paired;) {
      paired = false;
      const open = named.filter((receipt) => !pairs.has(receipt.key) && receipt.name);
      for (const receipt of open) {
        const fits = rows.filter((row) => !used.has(row.key) && sameRef(row, receipt) && strength(row, receipt) === tier);
        const best = rows.filter((row) => !used.has(row.key) && sameRef(row, receipt)).every((row) => strength(row, receipt) <= tier);
        if (fits.length !== 1 || !best) continue;

        const rivals = open.filter((other) => !pairs.has(other.key) && sameRef(fits[0], other) && strength(fits[0], other) >= tier);
        if (rivals.length === 1) paired = take(receipt, fits) || paired;
      }
    }
  }

  return {
    pairs,
    named: Object.fromEntries(named.map((receipt) => [receipt.key, receipt.name])),
    missing: rows.filter((row) => !used.has(row.key)),
    extra: named.filter((receipt) => !pairs.has(receipt.key))
  };
};
