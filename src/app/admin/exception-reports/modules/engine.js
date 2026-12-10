/** The three-way check in one pure pass over the re-order report, PO and Sales Contract */

const number = (value) => (value == null ? null : Number(value));
const round = (value, places) => (value == null ? null : Math.round(Number(value) * 10 ** places) / 10 ** places);
const sizeKey = (line) => [number(line.gsm), number(line.width_mm), number(line.length_mm)].join('|');
const hasSize = (line) => number(line.gsm) != null || number(line.width_mm) != null || number(line.length_mm) != null;
const canonicalUnit = (unit) => {
  const raw = String(unit ?? '')
    .trim()
    .toUpperCase();
  if (!raw || /^(?:M\/?TONS?|MTS?|TNE|TONNES?|TONS?)$/.test(raw)) return 'MT';
  if (/^KGS?$/.test(raw)) return 'KG';

  return raw;
};
const shownUnit = (unit) => {
  const canonical = canonicalUnit(unit);
  return canonical === 'MT' || canonical === 'KG' ? canonical : String(unit).trim();
};
const weightKg = (line) => {
  const value = number(line.quantity);
  const unit = canonicalUnit(line.unit);
  if (value == null) return null;

  return unit === 'MT' ? round(value * 1000, 6) : unit === 'KG' ? round(value, 6) : null;
};
const compareQuantity = (expectedLine, actualLine) => {
  const [expectedKg, actualKg] = [weightKg(expectedLine), weightKg(actualLine)];
  if (expectedKg != null && actualKg != null) return { equal: expectedKg === actualKg, compatible: true, change: expectedKg ? ((actualKg - expectedKg) / expectedKg) * 100 : Infinity };

  const sameUnit = canonicalUnit(expectedLine.unit) === canonicalUnit(actualLine.unit);
  const [expected, actual] = [number(expectedLine.quantity), number(actualLine.quantity)];
  if (!sameUnit) return { equal: false, compatible: false, change: null };

  return { equal: expected === actual, compatible: true, change: expected ? ((actual - expected) / expected) * 100 : Infinity };
};
const quantity = (line) => (number(line.quantity) == null ? 'Unreadable' : `${number(line.quantity)} ${shownUnit(line.unit)}`);
const price = (line, currency) => (number(line.unit_price) == null ? 'Unreadable' : `${line.currency ?? currency ?? ''} ${number(line.unit_price).toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1')}`.trim());
const describe = (line) => line.stock_code ?? [line.grade, line.gsm && `${number(line.gsm)}GSM`, line.width_mm && `${number(line.width_mm)} x ${number(line.length_mm)} mm`].filter(Boolean).join(' ');
const month = (value) => (value ? new Date(value).toLocaleString('en-SG', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : null);
const sameMonth = (a, b) => String(a).slice(0, 7) === String(b).slice(0, 7);

/** Stable identity of a line across document revisions */
export const itemKey = (line) =>
  line
    ? [
      line.stock_code ?? '',
      line.grade ?? '',
      number(line.gsm) ?? '',
      number(line.width_mm) ?? '',
      number(line.length_mm) ?? '',
      line.stock_code || line.grade || line.gsm != null || line.width_mm != null
        ? ''
        : String(line.description ?? '')
          .trim()
          .toUpperCase()
    ].join('|')
    : null;

/** Pairs lines with unused candidates, running each matcher pass across all lines before falling back */
export const pair = (lines, candidates, matchers) => {
  const used = new Set();
  const matched = new Map();
  for (const matches of matchers) {
    for (const line of lines) {
      if (matched.has(line.id)) continue;

      const test = matches.unique ?? matches;
      const options = candidates.filter((candidate) => !used.has(candidate.id) && test(line, candidate));
      const rivals = matches.unique && options.length === 1 ? lines.filter((other) => !matched.has(other.id) && test(other, options[0])) : [];
      const found = matches.unique ? (options.length === 1 && rivals.length === 1 ? options[0] : null) : options[0];
      if (found) {
        used.add(found.id);
        matched.set(line.id, found);
      }
    }
  }
  return { pairs: lines.map((line) => [line, matched.get(line.id) ?? null]), unmatched: candidates.filter((candidate) => !used.has(candidate.id)) };
};

const sameSpec = (a, b) => a == null || b == null || a === b;
const compatibleSpecs = (line, candidate) =>
  (!line.grade || !candidate.grade || line.grade === candidate.grade) && sameSpec(number(line.gsm), number(candidate.gsm)) && sameSpec(number(line.width_mm), number(candidate.width_mm))
  && sameSpec(number(line.length_mm), number(candidate.length_mm));

// Suppliers name grades their own way ("2/SIDE COATED ART CARD (KNIGHT)" for NEO KNIGHT), so generic words don't count
const GENERIC_WORDS = new Set(['SIDE', 'COATED', 'UNCOATED', 'ART', 'CARD', 'PAPER', 'BOARD', 'GLOSS', 'MATT', 'SILK', 'WHITE', 'SHEET', 'SHEETS', 'GSM', 'GRADE', 'C1S', 'C2S']);
const nameWords = (grade) =>
  new Set(
    String(grade ?? '')
      .toUpperCase()
      .split(/[^A-Z0-9]+/)
      .filter((word) => word.length >= 3 && /[A-Z]/.test(word) && !GENERIC_WORDS.has(word))
  );
const shareName = (a, b) => [...nameWords(a)].some((word) => nameWords(b).has(word));
const sameName = (a, b) => nameWords(a).size > 0 && [...nameWords(a)].sort().join() === [...nameWords(b)].sort().join();
const conflicting = (line, candidate) =>
  Boolean(line.stock_code && candidate.stock_code && line.stock_code !== candidate.stock_code) || (nameWords(line.grade).size > 0 && nameWords(candidate.grade).size > 0 && !shareName(line.grade, candidate.grade));
const fullSpec = (line) => number(line.gsm) != null && number(line.width_mm) != null && number(line.length_mm) != null;

export const PO_SC_MATCHERS = [
  (line, candidate) => Boolean(line.stock_code && candidate.stock_code) && line.stock_code === candidate.stock_code && compatibleSpecs(line, candidate),
  (line, candidate) => sizeKey(line) === sizeKey(candidate) && Boolean(line.grade && candidate.grade) && line.grade === candidate.grade,
  (line, candidate) => hasSize(line) && sizeKey(line) === sizeKey(candidate) && (!line.grade || !candidate.grade),
  // These two only pair when exactly one line and one candidate fit, so row order never decides
  { unique: (line, candidate) => fullSpec(line) && sizeKey(line) === sizeKey(candidate) && sameName(line.grade, candidate.grade) },
  { unique: (line, candidate) => fullSpec(line) && sizeKey(line) === sizeKey(candidate) && shareName(line.grade, candidate.grade) },
  { unique: (line, candidate) => fullSpec(line) && sizeKey(line) === sizeKey(candidate) && !conflicting(line, candidate) }
];
export const REORDER_PO_MATCHERS = [(line, candidate) => Boolean(line.stock_code && candidate.stock_code) && line.stock_code === candidate.stock_code, (line, candidate) => hasSize(line) && sizeKey(line) === sizeKey(candidate)];

/** PO against SC must match exactly; re-order against PO is information */
export const checkOrder = ({ REORDER: reorder, PO: po, SC: sc }) => {
  const exceptions = [];
  const matches = [];
  const add = (exception) => exceptions.push({ severity: 'BLOCKING', status: 'OPEN', item_key: null, ...exception });

  if (po && sc) {
    if (po.currency && sc.currency && po.currency !== sc.currency)
      add({ type: 'CURRENCY_MISMATCH', field: 'currency', expected: po.currency, actual: sc.currency, message: `The Sales Contract is in ${sc.currency}, but the PO is in ${po.currency}.` });
    if (po.shipment_month && sc.shipment_month && !sameMonth(po.shipment_month, sc.shipment_month)) {
      const [expected, actual] = [month(po.shipment_month), month(sc.shipment_month)];
      add({ type: 'DATE_MISMATCH', field: 'shipment_month', expected, actual, message: `The Sales Contract ships in ${actual}, but the PO asks for ${expected}.` });
    }

    const { pairs, unmatched } = pair(po.lines, sc.lines, PO_SC_MATCHERS);
    for (const [poLine, scLine] of pairs) {
      const key = itemKey(poLine);
      if (!scLine) {
        add({ type: 'MISSING_ITEM', field: 'line', po_line_id: poLine.id, item_key: key, expected: describe(poLine), actual: null, message: `${describe(poLine)} is on the PO but not on the Sales Contract.` });
        continue;
      }

      matches.push([scLine.id, poLine.id]);
      const ids = { po_line_id: poLine.id, sc_line_id: scLine.id, item_key: key };
      const unread = [['PO', poLine], ['Sales Contract', scLine]];
      const missing = (field) => unread.filter(([, line]) => number(line[field]) == null).map(([name]) => name);
      if (missing('quantity').length)
        add({
          type: 'QTY_MISMATCH',
          field: 'quantity',
          ...ids,
          expected: quantity(poLine),
          actual: quantity(scLine),
          message: `The ${missing('quantity').join(' and ')} quantity for ${describe(poLine)} couldn't be read. Enter it to finish the check.`
        });
      else {
        const qtyDiff = compareQuantity(poLine, scLine);
        const detail = { type: 'QTY_MISMATCH', field: 'quantity', ...ids, expected: quantity(poLine), actual: quantity(scLine) };
        if (!qtyDiff.compatible) add({ ...detail, message: `The Sales Contract quantity (${quantity(scLine)}) uses a different unit from the PO (${quantity(poLine)}).` });
        else if (!qtyDiff.equal) add({ ...detail, message: `The Sales Contract quantity is ${Math.abs(qtyDiff.change).toFixed(1).replace(/\.0$/, '')}% ${qtyDiff.change > 0 ? 'above' : 'below'} the PO. They must match exactly.` });
      }

      const [expected, actual] = [price(poLine, po.currency), price(scLine, sc.currency)];
      if (missing('unit_price').length)
        add({ type: 'PRICE_MISMATCH', field: 'unit_price', ...ids, expected, actual, message: `The ${missing('unit_price').join(' and ')} unit price for ${describe(poLine)} couldn't be read. Enter it to finish the check.` });
      else if (round(poLine.unit_price, 4) !== round(scLine.unit_price, 4))
        add({ type: 'PRICE_MISMATCH', field: 'unit_price', ...ids, expected, actual, message: `The Sales Contract price (${actual}) does not match the PO (${expected}).` });
    }
    for (const scLine of unmatched) add({ type: 'EXTRA_ITEM', field: 'line', sc_line_id: scLine.id, item_key: itemKey(scLine), expected: null, actual: describe(scLine), message: `${describe(scLine)} is on the Sales Contract but not on the PO.` });
  }

  if (reorder && po) {
    const { pairs } = pair(reorder.lines, po.lines, REORDER_PO_MATCHERS);
    for (const [reorderLine, poLine] of pairs) {
      if (!poLine)
        add({
          type: 'NOT_ON_PO',
          severity: 'INFO',
          field: 'line',
          reorder_line_id: reorderLine.id,
          item_key: itemKey(reorderLine),
          expected: describe(reorderLine),
          actual: null,
          message: `${describe(reorderLine)} was requested in the re-order report but isn't on the PO.`
        });
      else {
        matches.push([reorderLine.id, poLine.id]);
        if (!compareQuantity(reorderLine, poLine).equal)
          add({
            type: 'REORDER_QTY_DIFF',
            severity: 'INFO',
            field: 'quantity',
            reorder_line_id: reorderLine.id,
            po_line_id: poLine.id,
            item_key: itemKey(poLine),
            expected: quantity(reorderLine),
            actual: quantity(poLine),
            message: `The PO orders ${quantity(poLine)} against a re-order request of ${quantity(reorderLine)}.`
          });
      }
    }
  }

  const blocking = exceptions.filter((exception) => exception.severity === 'BLOCKING').length;
  return { exceptions, matches, blocking, info: exceptions.length - blocking };
};

/** Keeps earlier acceptances for unchanged differences on the same item, without promoting INFO to BLOCKING */
export const carryOver = (exceptions, previous) => {
  const keyOf = (entry) => entry.item_key ?? (entry.item ? itemKey(entry.item) : null);
  const used = new Set();
  return exceptions.map((exception) => {
    const index = previous.findIndex((old, at) =>
      !used.has(at) && old.status === 'ACCEPTED' && (old.severity !== 'INFO' || exception.severity !== 'BLOCKING') && old.type === exception.type && old.field === exception.field && old.expected === exception.expected
      && old.actual === exception.actual && keyOf(old) === keyOf(exception)
    );
    if (index === -1) return exception;

    used.add(index);
    const accepted = previous[index];
    return { ...exception, status: 'ACCEPTED', resolution_note: accepted.resolution_note, resolved_by: accepted.resolved_by, resolved_at: accepted.resolved_at };
  });
};
