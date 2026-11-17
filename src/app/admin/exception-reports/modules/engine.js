/** The three-way check in one pure pass over the re-order report, PO and Sales Contract */

const number = (value) => (value == null ? null : Number(value));
const sizeKey = (line) => [number(line.gsm), number(line.width_mm), number(line.length_mm)].join('|');
const quantity = (line) => `${number(line.quantity)} ${/^KG/i.test(line.unit ?? '') ? 'KG' : 'MT'}`;
const price = (line, currency) => `${line.currency ?? currency ?? ''} ${number(line.unit_price)?.toFixed(2)}`.trim();
const describe = (line) => line.stock_code ?? [line.grade, line.gsm && `${number(line.gsm)}GSM`, line.width_mm && `${number(line.width_mm)} x ${number(line.length_mm)} mm`].filter(Boolean).join(' ');
const month = (value) => (value ? new Date(value).toLocaleString('en-SG', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : null);
const sameMonth = (a, b) => String(a).slice(0, 7) === String(b).slice(0, 7);

/** Tolerance from a Sales Contract clause such as "+/- 10% in quantity and amount" */
export const parseVariation = (text) => {
  const clause = String(text ?? '').toUpperCase();
  const both = clause.match(/(?:\+\s*\/\s*-|±|PLUS\s+OR\s+MINUS|MORE\s+OR\s+LESS)(?:\s+OF)?\s*(\d+(?:\.\d+)?)\s*%/);
  const plus = clause.match(/(?:\+|PLUS|UP\s+TO)(?:\s+OF)?\s*(\d+(?:\.\d+)?)\s*%/);
  const minus = clause.match(/(?:-|MINUS)(?:\s+OF)?\s*(\d+(?:\.\d+)?)\s*%/);
  const found = both ?? plus ?? minus;
  if (!found) return null;

  const option = /BUYER'?S?\s+OPTION/.test(clause) ? 'buyer' : /SELLER'?S?\s+OPTION/.test(clause) ? 'seller' : null;
  return { percent: Number(found[1]), above: Boolean(both || plus), below: Boolean(both || minus), option, text: String(text).trim() };
};
export const describeVariation = (clause) => (clause ? `${clause.above && clause.below ? '±' : clause.above ? '+' : '-'}${clause.percent}%` : 'none');

/** Pairs each line with one unused candidate, trying matchers in order */
const pair = (lines, candidates, matchers) => {
  const used = new Set();
  const pairs = lines.map((line) => {
    for (const matches of matchers) {
      const found = candidates.find((candidate) => !used.has(candidate.id) && matches(line, candidate));
      if (found) {
        used.add(found.id);
        return [line, found];
      }
    }
    return [line, null];
  });
  return { pairs, unmatched: candidates.filter((candidate) => !used.has(candidate.id)) };
};

/** PO against SC is blocking unless the SC's own clause covers the quantity; re-order against PO is information */
export const checkOrder = ({ REORDER: reorder, PO: po, SC: sc }, { previousClause = null } = {}) => {
  const exceptions = [];
  const matches = [];
  const add = (exception) => exceptions.push({ severity: 'BLOCKING', status: 'OPEN', ...exception });

  if (po && sc) {
    if (po.currency && sc.currency && po.currency !== sc.currency)
      add({ type: 'CURRENCY_MISMATCH', field: 'currency', expected: po.currency, actual: sc.currency, message: `The Sales Contract is in ${sc.currency}, but the PO is in ${po.currency}.` });
    if (po.shipment_month && sc.shipment_month && !sameMonth(po.shipment_month, sc.shipment_month)) {
      const [expected, actual] = [month(po.shipment_month), month(sc.shipment_month)];
      add({ type: 'DATE_MISMATCH', field: 'shipment_month', expected, actual, message: `The Sales Contract ships in ${actual}, but the PO asks for ${expected}.` });
    }

    const clause = parseVariation(sc.variation_text);
    const before = parseVariation(previousClause);
    const clauseFlag = (message) => add({ type: 'VARIATION_CLAUSE', severity: 'INFO', field: 'variation_text', expected: previousClause, actual: sc.variation_text, message });
    if (!clause && before) clauseFlag(`This Sales Contract has no variation clause, but the seller's last one allowed ${describeVariation(before)}. Quantities must match exactly.`);
    else if (clause && before && describeVariation(clause) !== describeVariation(before)) clauseFlag(`The clause changed from ${describeVariation(before)} on the seller's last Sales Contract to ${describeVariation(clause)}.`);
    if (clause && !(clause.above && clause.below)) clauseFlag(`The clause only allows the quantity to go ${clause.above ? 'up' : 'down'} by ${clause.percent}%.`);
    if (clause?.option === 'buyer') clauseFlag("The variation is at the buyer's option, so OVOL decides whether to take it.");

    const { pairs, unmatched } = pair(po.lines, sc.lines, [(line, candidate) => sizeKey(line) === sizeKey(candidate) && (!line.grade || !candidate.grade || line.grade === candidate.grade), (line, candidate) => sizeKey(line) === sizeKey(candidate)]);
    for (const [poLine, scLine] of pairs) {
      if (!scLine) {
        add({ type: 'MISSING_ITEM', field: 'line', po_line_id: poLine.id, expected: describe(poLine), actual: null, message: `${describe(poLine)} is on the PO but not on the Sales Contract.` });
        continue;
      }

      matches.push([scLine.id, poLine.id]);
      const ids = { po_line_id: poLine.id, sc_line_id: scLine.id };
      const [ordered, contracted] = [number(poLine.quantity), number(scLine.quantity)];
      if (ordered !== contracted) {
        const change = ordered ? ((contracted - ordered) / ordered) * 100 : Infinity;
        const shown = `${Math.abs(change).toFixed(1).replace(/\.0$/, '')}% ${change > 0 ? 'above' : 'below'} the PO`;
        const covered = clause && Math.abs(change) <= clause.percent + 1e-9 && (change > 0 ? clause.above : clause.below);
        const detail = { type: 'QTY_MISMATCH', field: 'quantity', ...ids, expected: quantity(poLine), actual: quantity(scLine) };
        if (covered) add({ ...detail, severity: 'INFO', message: `The Sales Contract quantity is ${shown}, within its ${describeVariation(clause)} clause. Confirm the supplier meant to contract a different quantity.` });
        else add({ ...detail, message: `The Sales Contract quantity is ${shown}${clause ? `, beyond its ${describeVariation(clause)} clause` : '. There is no variation clause, so it must match exactly'}.` });
      }
      if (number(poLine.unit_price) !== number(scLine.unit_price)) {
        const [expected, actual] = [price(poLine, po.currency), price(scLine, sc.currency)];
        add({ type: 'PRICE_MISMATCH', field: 'unit_price', ...ids, expected, actual, message: `The Sales Contract price (${actual}) does not match the PO (${expected}).` });
      }
    }
    for (const scLine of unmatched)
      add({ type: 'EXTRA_ITEM', field: 'line', sc_line_id: scLine.id, expected: null, actual: describe(scLine), message: `${describe(scLine)} is on the Sales Contract but not on the PO.` });
  }

  if (reorder && po) {
    const { pairs } = pair(reorder.lines, po.lines, [(line, candidate) => Boolean(line.stock_code) && line.stock_code === candidate.stock_code, (line, candidate) => sizeKey(line) === sizeKey(candidate)]);
    for (const [reorderLine, poLine] of pairs) {
      if (!poLine)
        add({ type: 'NOT_ON_PO', severity: 'INFO', field: 'line', reorder_line_id: reorderLine.id, expected: describe(reorderLine), actual: null, message: `${describe(reorderLine)} was requested in the re-order report but isn't on the PO.` });
      else if (number(reorderLine.quantity) !== number(poLine.quantity))
        add({
          type: 'REORDER_QTY_DIFF',
          severity: 'INFO',
          field: 'quantity',
          reorder_line_id: reorderLine.id,
          po_line_id: poLine.id,
          expected: quantity(reorderLine),
          actual: quantity(poLine),
          message: `The PO orders ${quantity(poLine)} against a re-order request of ${quantity(reorderLine)}.`
        });
    }
  }

  const blocking = exceptions.filter((exception) => exception.severity === 'BLOCKING').length;
  return { exceptions, matches, blocking, info: exceptions.length - blocking };
};

/** Keeps earlier acceptances for differences that come back on a re-check */
export const carryOver = (exceptions, previous) =>
  exceptions.map((exception) => {
    const accepted = previous.find((old) => old.status === 'ACCEPTED' && old.type === exception.type && old.field === exception.field && old.expected === exception.expected && old.actual === exception.actual);
    return accepted ? { ...exception, status: 'ACCEPTED', resolution_note: accepted.resolution_note, resolved_by: accepted.resolved_by, resolved_at: accepted.resolved_at } : exception;
  });
