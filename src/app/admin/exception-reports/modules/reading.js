import { CURRENCY, toNumber, UNIT } from '@/app/admin/exception-reports/modules/numbers';
import { inflateRawSync } from 'node:zlib';

const CONFIRM_BELOW = 90;
const MAX_INFLATED = 20 * 1024 * 1024;
const MAX_CELLS = 250_000;
const GSM = /(\d{2,3}(?:\.\d+)?)\s*(?:G\/?SM|GSM|G\/M2|GM2|GMS?|GRAMS?)\b/gi;
const SIZE_MM = /(\d{2,4}(?:\.\d+)?)\s*(?:MM)?\s*[X×*]\s*(\d{2,4}(?:\.\d+)?)\s*MM\b/gi;
const SIZE_IN = /(\d{1,2}(?:\.\d+)?)\s*[X×*]\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|''|”|IN(?:CH(?:ES)?)?\b)/gi;
const MONTH_YEAR = /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s*(20\d{2})\b/i;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const COMPANY = /\b(SDN\.?\s*BHD|PTE\.?\s*LTD|LIMITED|CO\.?,?\s*LTD|LTD|INC|CORP(?:ORATION)?|TRADING|GMBH)\b/i;
const SUMMARY = /^\s*(?:(?:SUB|GRAND|CONTRACT|ORDER|INVOICE|OVERALL|PAGE|NET)\s*-?\s*)?TOTALS?(?:\s+(?:AMOUNT|VALUE|SUM|QTY|QUANTITY|PRICE|COST|[A-Z]{3})|\s*\([^)]*\))*\s*[:.-]?\s*$/i;

/** Column roles by header text; order matters so "USD/MT" is a price and "Total Quantity" is a quantity */
const ROLES = [
  ['amount', /AMOUNT|VALUE|\bSUM\b|TOTAL\s+PRICE/],
  ['price', /PRICE|RATE|\bU\/?P\b|[A-Z]{3}\s*\/\s*(?:MTS?|TONS?|TONNES?|M\/TONS?|KGS?)\b|PER\s+(?:MTS?|TONS?|TONNES?|KGS?)\b/],
  ['quantity', /QTY|QUANTITY|TO\s*BUY|M\/?TONS?\b|\bMTS?\b|\bTNE\b|TONNES?|\bTONS?\b|\bKGS?\b/],
  ['amount', /\bTOTAL\b/],
  ['code', /STOCK|CODE|ITEM\s*NO|SKU/],
  ['description', /DESC|PARTICULAR|PRODUCT|ITEM|SPECIFICATION|GRADE|COMMODITY/]
];
const roleOf = (header) => ROLES.find(([, pattern]) => pattern.test(header.toUpperCase()))?.[0] ?? null;

const round = (value, places = 3) => Math.round(value * 10 ** places) / 10 ** places;
const money = (value) => value.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Notes and terms under a table often spill into its grid; a real line has a number somewhere */
const looksLikeLine = (quantityText, priceText, amountText) => {
  if ([quantityText, priceText, amountText].some((text) => toNumber(text) != null)) return true;

  const characters = quantityText.replace(/\s/g, '');
  return characters.length > 0 && (characters.match(/\d/g) ?? []).length * 2 >= characters.length;
};
const unitOf = (...texts) => {
  const found = texts.map((text) => String(text ?? '').match(UNIT)?.[1]).find(Boolean);
  return found ? (/^KG/i.test(found) ? 'KG' : 'MT') : null;
};
const currencyOf = (...texts) =>
  texts
    .map(
      (text) =>
        String(text ?? '')
          .toUpperCase()
          .match(CURRENCY)?.[1]
    )
    .find(Boolean) ?? null;

/** OCR often reads a 0 next to a unit as the letter O, as in "940. OMM" */
const fixDigits = (text) => text.replace(/(\d)\.\s*O(?=\s*MM\b)/gi, '$1.0').replace(/(\d)O(?=\s*(?:MM|GSM)\b)/gi, (_, digit) => `${digit}0`);

/** Size fragments left over when a size is split across columns, such as "826.0 X" */
const LEFTOVER = new RegExp(`^(?:\\d+(?:\\.\\d+)?(?:MM|CM|"|”|'')?|[X×*]|${UNIT.source}|${CURRENCY.source})$`, 'i');
const containsWords = (text, words) => new RegExp(`(?:^|[^A-Z0-9])${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^A-Z0-9])`).test(text);

/** Grade, GSM and size from a description, with grade aliases or a known grade name applied */
const describe = (description, aliases) => {
  const text = fixDigits(description);
  const upper = text.toUpperCase();
  const gsm = [...text.matchAll(GSM)][0];
  const mm = [...text.matchAll(SIZE_MM)][0];
  const inches = [...text.matchAll(SIZE_IN)][0];
  const [width, length] = mm ? [Number(mm[1]), Number(mm[2])] : inches ? [Math.round(Number(inches[1]) * 25.4), Math.round(Number(inches[2]) * 25.4)] : [null, null];
  const written = text
    .replace(GSM, ' ')
    .replace(SIZE_MM, ' ')
    .replace(SIZE_IN, ' ')
    .replace(/[;,:]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !LEFTOVER.test(word))
    .join(' ');
  const byLength = [...aliases].sort((a, b) => b.alias.length - a.alias.length);
  const alias = byLength.find(({ alias }) => upper.includes(alias.toUpperCase()));
  const known = [...new Set(aliases.map(({ grade }) => grade.toUpperCase()))].sort((a, b) => b.length - a.length).find((grade) => containsWords(upper, grade));
  return {
    written: { grade: written || null, gsm: gsm?.[0] ?? null, size: mm?.[0] ?? inches?.[0] ?? null },
    grade: alias?.grade ?? known ?? (written.toUpperCase() || null),
    gsm: gsm ? Number(gsm[1]) : null,
    width,
    length
  };
};

/** One line, shaped for both the review screen and the database */
const makeLine = ({ lineNo, code, description, quantityText, priceText, unit, currency, aliases }) => {
  const item = describe(description, aliases);
  const quantity = toNumber(quantityText);
  const price = toNumber(priceText);
  return {
    lineNo,
    written: { code: code || null, ...item.written, quantity: quantityText || null, price: priceText || null },
    standard: {
      code: code || null,
      grade: item.grade,
      gsm: item.gsm == null ? null : `${item.gsm} g/m²`,
      size: item.width ? `${item.width} x ${item.length} mm` : null,
      quantity: quantity == null ? null : `${round(quantity)} ${unit ?? 'MT'}`,
      price: price == null ? null : `${currency ?? ''} ${money(price)}`.trim()
    },
    value: { stock_code: code || null, description, grade: item.grade, gsm: item.gsm, width_mm: item.width, length_mm: item.length, quantity, unit: unit ?? 'MT', unit_price: price, currency }
  };
};

/** Header details from the text lines */
const readDetails = (lines, kind) => {
  const find = (pattern) => lines.map((line) => line.match(pattern)).find(Boolean);
  const poNumber = find(/(?:\bP\.?\s?O\b\.?|PURCHASE\s+ORDER|\bORDER)\s*(?:NO\.?|NUMBER|#)?\s*[:.-]?\s*(\d{4,})/i)?.[1] ?? null;
  const contract = find(/(?:CONTRACT|\bS\/?C)\s*(?:NO\.?|NUMBER|#|REF\.?)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/-]{2,})/i)?.[1] ?? null;
  const labelled = find(/^(?:SELLER|SUPPLIER|VENDOR|SOLD BY)\s*[:.-]\s*(.+)$/i)?.[1];
  const party = (labelled ?? lines.find((line) => COMPANY.test(line) && !/OVOL/i.test(line)) ?? null)?.trim().slice(0, 255) ?? null;
  const currencies = new Map();
  for (const line of lines) for (const [code] of line.toUpperCase().matchAll(new RegExp(CURRENCY.source, 'g'))) currencies.set(code, (currencies.get(code) ?? 0) + 1);
  const currency = [...currencies.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // The shipment date sits on an ETD or shipment line, or on the line after a "Shipment:" heading
  const dated = (line) => MONTH_YEAR.test(line ?? '');
  const shipmentAt = [/\bETD\b/i, /\b(SHIPMENT|DELIVERY)\b/i]
    .flatMap((pattern) => lines.map((line, index) => (pattern.test(line) && (dated(line) || (/:\s*$/.test(line) && dated(lines[index + 1]))) ? index : -1)))
    .find((index) => index !== -1);
  const shipmentText = shipmentAt == null
    ? null
    : (dated(lines[shipmentAt]) ? lines[shipmentAt] : `${lines[shipmentAt]} ${lines[shipmentAt + 1]}`)
      .replace(/^\s*(SHIPMENT|DELIVERY)\b[\s:.-]*/i, '')
      .trim()
      .slice(0, 255);
  const month = shipmentText?.toUpperCase().match(MONTH_YEAR);
  const variationText = lines.find((line) =>
    /(\+\s*\/?\s*-?|±|PLUS|MINUS|MORE OR LESS|UP TO)(\s+OF)?\s*\d+(\.\d+)?\s*%/i.test(line) && /QUANTIT|\bQTY\b|TOLERANCE|VARIATION|MORE OR LESS/i.test(line)
    && (/QUANTIT|\bQTY\b|\bTONS?\b|\bTONNES?\b|\bMTS?\b|\bKGS?\b/i.test(line) || !/\b(AMOUNT|VALUE|PRICE|GSM|GRAMMAGE|THICKNESS|CALIPER|MOISTURE|BRIGHTNESS)\b/i.test(line))
  )?.trim() ?? null;
  return {
    poNumber,
    reference: kind === 'SC' ? contract : kind === 'PO' ? poNumber : null,
    party,
    currency,
    shipmentText,
    shipmentMonth: month ? `${month[2]}-${String(MONTHS.indexOf(month[1]) + 1).padStart(2, '0')}-01` : null,
    variationText
  };
};

/** Whether a value is accepted, confirmed or entered by hand */
const routeField = (field) => {
  if (field.value == null) return { ...field, route: 'enter', reason: field.reason ?? "Couldn't read this value" };
  if (field.reason) return { ...field, route: 'confirm' };
  if (field.corroborated) return { ...field, route: 'accept' };
  if (field.confidence < CONFIRM_BELOW) return { ...field, route: 'confirm', reason: field.confidence < 60 ? 'Hard to read' : 'Low confidence in this value' };

  return { ...field, route: 'accept' };
};

/** Textract blocks to lines, plus located, scored fields for each number */
export const parseTextract = (blocks, { kind, hasText, aliases }) => {
  const byId = new Map(blocks.map((block) => [block.Id, block]));
  const children = (block) =>
    (block.Relationships ?? [])
      .filter((relation) => relation.Type === 'CHILD')
      .flatMap((relation) => relation.Ids)
      .map((id) => byId.get(id))
      .filter(Boolean);
  const words = (cell) => children(cell).filter((block) => block.BlockType === 'WORD');
  const textOf = (cell) =>
    cell
      ? words(cell)
        .map((word) => word.Text)
        .join(' ')
        .trim()
      : '';
  const lineTexts = blocks.filter((block) => block.BlockType === 'LINE').map((block) => block.Text);
  const details = readDetails(lineTexts, kind);

  const lines = [];
  const fields = [];
  let amounts = 0;
  let quantities = 0;
  for (const table of blocks.filter((block) => block.BlockType === 'TABLE')) {
    const grid = new Map();
    for (const cell of children(table).filter((block) => block.BlockType === 'CELL')) grid.set(cell.RowIndex, { ...grid.get(cell.RowIndex), [cell.ColumnIndex]: cell });
    const rowNumbers = [...grid.keys()].sort((a, b) => a - b);
    const headerRows = rowNumbers.filter((row) => Object.values(grid.get(row)).some((cell) => cell.EntityTypes?.includes('COLUMN_HEADER')));
    const headers = headerRows.length ? headerRows : rowNumbers.slice(0, 1);
    const columns = {};
    for (const row of headers) for (const [column, cell] of Object.entries(grid.get(row))) columns[column] = `${columns[column] ?? ''} ${textOf(cell)}`.trim();
    const roles = Object.fromEntries(
      Object.entries(columns)
        .map(([column, header]) => [roleOf(header), Number(column)])
        .filter(([role]) => role)
        .reverse()
    );
    if (!roles.quantity) continue;

    // Specs often sit in a column with no header, such as "230GSM ; 826MM X 1143MM" beside the product name
    const untitled = Object.keys(columns)
      .map(Number)
      .filter((column) => !columns[column] && !Object.values(roles).includes(column));
    for (const row of rowNumbers.filter((number) => !headers.includes(number))) {
      const cells = grid.get(row);
      const at = (role) => (roles[role] ? cells[roles[role]] : null);
      const description = roles.description
        ? [roles.description, ...untitled]
          .map((column) => textOf(cells[column]))
          .filter(Boolean)
          .join(' ')
        : Object.entries(cells)
          .filter(([column]) => !Object.values(roles).includes(Number(column)))
          .map(([, cell]) => textOf(cell))
          .join(' ')
          .trim();
      const field = (role, n, label) => {
        const cell = at(role);
        const read = textOf(cell);
        const scores = cell ? words(cell).map((word) => word.Confidence) : [];
        const confidence = scores.length ? Math.min(...scores) : 0;
        return { id: `line-${n}-${role}`, line: n, key: role, label, read, value: toNumber(read), confidence: round(confidence, 1), page: cell?.Page ?? 1, polygon: cell?.Geometry?.Polygon ?? null };
      };

      const label = description
        || textOf(at('code'))
        || Object.entries(cells)
          .filter(([column]) => ![roles.quantity, roles.price, roles.amount].includes(Number(column)))
          .map(([, cell]) => textOf(cell))
          .find(Boolean)
        || '';
      // A total's label can land in any column, and an unnamed figure equal to the lines' sum is a total too
      const quantityValue = toNumber(textOf(at('quantity')));
      const unnamed = !description && !textOf(at('code'));
      const totalRow = unnamed
        && (Object.values(cells).some((cell) => /\bTOTALS?\b/i.test(textOf(cell))) || (lines.length > 1 && !textOf(at('price')) && quantityValue != null && Math.abs(quantityValue - quantities) < 0.001));
      if (SUMMARY.test(label) || totalRow) {
        if (roles.amount && textOf(at('amount'))) {
          const total = field('amount', 'total', 'Contract total');
          const reason = total.value != null && amounts && Math.abs(total.value - amounts) > 0.01 ? `Lines add up to ${money(amounts)}` : undefined;
          const corroborated = total.value != null && amounts > 0 && !reason;
          fields.push(routeField({ ...total, id: 'total', reason, corroborated, expect: amounts ? { value: round(amounts, 2), working: 'the sum of the lines' } : null }));
        }

        continue;
      }

      // A row with a stock code or a paper spec is an item even if its numbers can't be read; the check asks for them
      const identified = Boolean(textOf(at('code'))) || /\d\s*GSM\b/i.test(description);
      if (!identified && (!textOf(at('quantity')) || !looksLikeLine(textOf(at('quantity')), textOf(at('price')), textOf(at('amount'))))) continue;

      const n = lines.length + 1;
      const quantity = field('quantity', n, `Line ${n} quantity`);
      const price = field('price', n, `Line ${n} unit price`);
      const amount = roles.amount ? field('amount', n, `Line ${n} amount`) : null;
      const unit = unitOf(quantity.read, columns[roles.quantity]) ?? 'MT';
      const currency = currencyOf(price.read, columns[roles.price]) ?? details.currency;
      const expected = quantity.value != null && price.value != null ? round(quantity.value * price.value, 2) : null;
      const adds = amount?.value == null || expected == null || Math.abs(amount.value - expected) <= Math.max(0.01, expected * 0.005);
      // Three independent readings agreeing on quantity x price = amount vouch for each other
      const corroborated = amount?.value != null && expected != null && adds;
      lines.push(makeLine({ lineNo: n, code: textOf(at('code')), description, quantityText: quantity.read, priceText: price.read, unit, currency, aliases }));
      quantities += quantity.value ?? 0;
      fields.push(routeField({ ...quantity, corroborated }));
      if (roles.price) fields.push(routeField({ ...price, corroborated }));
      if (amount) {
        fields.push(
          routeField({
            ...amount,
            corroborated,
            expect: expected == null ? null : { value: expected, working: `${quantity.value} x ${price.value}` },
            reason: adds ? undefined : `Doesn't equal ${quantity.value} x ${price.value} = ${money(expected)}`
          })
        );
        amounts += amount.value ?? expected ?? 0;
      }
    }
  }

  const pages = blocks.filter((block) => block.BlockType === 'PAGE').length;
  const reading = { kind, source: hasText ? 'text' : 'scan', pages, ...details, lines, fields };
  return lines.length ? reading : { ...reading, error: 'No line items were found in this document.' };
};

/** Spreadsheet rows to lines, finding the header row by name */
export const parseRows = (rows, { kind, aliases }) => {
  const headerIndex = rows.findIndex((row) => row.map(roleOf).includes('quantity') && row.map(roleOf).filter(Boolean).length >= 2);
  const details = readDetails(
    rows.map((row) => row.join(' ')),
    kind
  );
  if (headerIndex === -1) return { kind, source: 'spreadsheet', ...details, lines: [], fields: [], error: 'No column of quantities was found in this sheet.' };

  const header = rows[headerIndex];
  const roles = Object.fromEntries(
    header
      .map((title, column) => [roleOf(title), column])
      .filter(([role]) => role)
      .reverse()
  );
  const descriptions = header.flatMap((title, column) => (roleOf(title) === 'description' ? [column] : []));
  const describeRow = (row) =>
    descriptions
      .map((column) => row[column]?.trim())
      .filter(Boolean)
      .join(' ');
  const labelOf = (row) =>
    (roles.description != null && row[roles.description]?.trim()) || (roles.code != null && row[roles.code]?.trim()) || row.find((cell, column) => ![roles.quantity, roles.price, roles.amount].includes(column) && cell?.trim()) || '';
  const isSummary = (row) => [labelOf(row), ...descriptions.map((column) => row[column])].some((text) => SUMMARY.test(text ?? ''));
  const lines = rows
    .slice(headerIndex + 1)
    .filter((row) => toNumber(row[roles.quantity]) != null && !isSummary(row))
    .map((row, index) =>
      makeLine({
        lineNo: index + 1,
        code: row[roles.code]?.trim(),
        description: describeRow(row),
        quantityText: row[roles.quantity]?.trim(),
        priceText: row[roles.price]?.trim(),
        unit: unitOf(row[roles.quantity], header[roles.quantity]) ?? 'MT',
        currency: currencyOf(row[roles.price], header[roles.price]) ?? details.currency,
        aliases
      })
    );
  return { kind, source: 'spreadsheet', ...details, lines, fields: [], ...(!lines.length && { error: 'No line items were found in this sheet.' }) };
};

/** Reads non-Textract files; null means send it to Textract */
export const readLocally = (extension, body, { kind, aliases }) => {
  if (extension === 'eml' || extension === 'msg') return { kind, source: 'email', lines: [], fields: [], error: "Emails can't be read yet. Upload the PDF attached to the email instead." };
  if (extension === 'xls') return { kind, source: 'spreadsheet', lines: [], fields: [], error: 'Old .xls files can’t be read. Save it as .xlsx and upload it again.' };
  if (extension !== 'csv' && extension !== 'xlsx') return null;

  try {
    if (extension === 'csv') return parseRows(readCsv(body), { kind, aliases });

    const sheets = openXlsx(body);
    let first = null;
    for (const sheet of sheets) {
      const reading = { ...parseRows(sheet.read(), { kind, aliases }), sheet: sheet.name };
      if (!reading.error) return reading;

      first ??= reading;
    }
    return { ...first, error: `No sheet has a table with a quantity column${sheets.length > 1 ? ` (checked ${sheets.map((sheet) => sheet.name).join(', ')})` : ''}.` };
  } catch {
    return { kind, source: 'spreadsheet', lines: [], fields: [], error: "This sheet couldn't be read. Check that it opens, then upload it again." };
  }
};

/** RFC 4180 CSV */
export const readCsv = (buffer) => {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') cell += text[++index];
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      rows.at(-1).push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;

      rows.at(-1).push(cell);
      cell = '';
      rows.push([]);
    } else cell += char;
  }
  rows.at(-1).push(cell);
  return rows.filter((row) => row.some((value) => value.trim()));
};

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (text) =>
  text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (match, entity) => (entity[0] === '#' ? String.fromCodePoint(Number.parseInt(entity.slice(entity[1] === 'x' ? 2 : 1), entity[1] === 'x' ? 16 : 10)) : (XML_ENTITIES[entity] ?? match)));
/** Excel's `_xHHHH_` escapes, dropping control characters they decode to */
const decodeExcel = (text) => text.replace(/_x([0-9a-f]{4})_/gi, (match, hex) => String.fromCodePoint(Number.parseInt(hex, 16))).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const textNodes = (xml) => [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1])).join('');

/** Cell values of one worksheet's XML, as rows */
const sheetRows = (sheet, shared, budget) => {
  const rows = new Map();
  for (const [, attributes, body = ''] of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, letters, row] = attributes.match(/r="([A-Z]{1,3})(\d+)"/) ?? [];
    if (!letters) continue;

    const column = [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
    const type = attributes.match(/t="(\w+)"/)?.[1];
    const raw = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
    const text = type === 's' ? shared[Number(raw)] : type === 'inlineStr' ? textNodes(body) : raw == null ? '' : decodeXml(raw);
    const value = text == null ? text : decodeExcel(text);
    if (value == null || value === '') continue;

    const number = Number(row);
    const cells = rows.get(number) ?? rows.set(number, []).get(number);
    cells[column] = (!type || type === 'n') && /^-?\d+\.\d{7,}$/.test(value) ? String(round(Number(value), 6)) : value;
  }
  return [...rows.keys()]
    .sort((a, b) => a - b)
    .map((number) => {
      const row = rows.get(number);
      budget.cells += row.length;
      if (budget.cells > MAX_CELLS) throw new Error('Worksheet is too wide');

      return Array.from(row, (value) => value ?? '');
    });
};

/** Opens an .xlsx zip and returns lazy worksheet readers in workbook order */
const openXlsx = (buffer) => {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) throw new Error('Not a zip file');

  const entries = new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = buffer.readUInt16LE(end + 10); index > 0; index--) {
    const [method, size, nameLength, extraLength, commentLength, local] = [10, 20, 28, 30, 32, 42].map((at, position) => (position === 1 || position === 5 ? buffer.readUInt32LE(offset + at) : buffer.readUInt16LE(offset + at)));
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + size);
    entries.set(name, () => (method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_INFLATED }) : data).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }

  const budget = { cells: 0 };
  let shared;
  const sharedStrings = () => (shared ??= entries.has('xl/sharedStrings.xml')
    ? [
      ...entries
        .get('xl/sharedStrings.xml')()
        .matchAll(/<si>([\s\S]*?)<\/si>/g)
    ].map((match) => textNodes(match[1]))
    : []);
  const relations = new Map(
    [...(entries.get('xl/_rels/workbook.xml.rels')?.() ?? '').matchAll(/<Relationship\b([^>]*?)\/?>/g)].map(([, attributes]) => [decodeXml(attributes.match(/\bId="([^"]*)"/)?.[1] ?? ''), decodeXml(attributes.match(/\bTarget="([^"]*)"/)?.[1] ?? '')])
      .filter(([id, target]) => id && target)
  );
  const pathOf = (relation) => {
    const target = relations.get(relation);
    return target ? `xl/${target.replace(/^\/?xl\//, '')}` : null;
  };
  const listed = [...(entries.get('xl/workbook.xml')?.() ?? '').matchAll(/<sheet\b([^>]*?)\/?>/g)]
    .map(([, attributes]) => ({
      name: decodeXml(attributes.match(/name="([^"]*)"/)?.[1] ?? ''),
      path: pathOf(decodeXml(attributes.match(/r:id="([^"]+)"/)?.[1] ?? ''))
    }))
    .filter((sheet) => sheet.path && entries.has(sheet.path));
  const sheets = listed.length ? listed : [{ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' }];
  return sheets.map(({ name, path }) => ({ name, read: () => sheetRows(entries.get(path)?.() ?? '', sharedStrings(), budget) }));
};

/** Every worksheet of an .xlsx as `{ name, rows }`, in workbook order, read from the zip directly */
export const readXlsx = (buffer) => openXlsx(buffer).map(({ name, read }) => ({ name, rows: read() }));
