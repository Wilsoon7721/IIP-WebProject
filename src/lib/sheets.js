import { inflateRawSync } from 'node:zlib';

const MAX_INFLATED = 20 * 1024 * 1024;
const MAX_WORKBOOK_INFLATED = 40 * 1024 * 1024;
const MAX_CELLS = 250_000;
const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;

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
export const openXlsx = (buffer) => {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) throw new Error('Not a zip file');

  // Each entry is capped, and so is the whole workbook, so many small entries can't inflate without limit
  let inflated = 0;
  const inflate = (data) => {
    const remaining = MAX_WORKBOOK_INFLATED - inflated;
    if (remaining <= 0) throw new Error('Workbook is too large');

    const out = inflateRawSync(data, { maxOutputLength: Math.min(MAX_INFLATED, remaining) });
    inflated += out.length;
    return out;
  };
  const entries = new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = buffer.readUInt16LE(end + 10); index > 0; index--) {
    const [method, size, nameLength, extraLength, commentLength, local] = [10, 20, 28, 30, 32, 42].map((at, position) => (position === 1 || position === 5 ? buffer.readUInt32LE(offset + at) : buffer.readUInt16LE(offset + at)));
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + size);
    entries.set(name, () => (method === 8 ? inflate(data) : data).toString('utf8'));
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
