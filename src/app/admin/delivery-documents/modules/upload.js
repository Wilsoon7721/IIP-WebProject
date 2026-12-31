import { createHash } from 'node:crypto';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const SOURCE_TYPES = ['AUTO', 'PDF', 'IMAGE', 'TXT', 'CSV', 'PRONTO'];
const TYPES = {
  pdf: { contentType: 'application/pdf', sourceType: 'PDF' },
  png: { contentType: 'image/png', sourceType: 'IMAGE' },
  jpg: { contentType: 'image/jpeg', sourceType: 'IMAGE' },
  jpeg: { contentType: 'image/jpeg', sourceType: 'IMAGE' },
  txt: { contentType: 'text/plain', sourceType: 'TXT' },
  csv: { contentType: 'text/csv', sourceType: 'CSV' },
  prn: { contentType: 'text/plain', sourceType: 'PRONTO' },
  pronto: { contentType: 'text/plain', sourceType: 'PRONTO' }
};

const fail = (code, message, status = 400) => ({ error: { code, message, status } });

const hasControl = (value, allowTextLayout = false) => {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (allowTextLayout && [9, 10, 12, 13].includes(code)) continue;
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
};

const fileExtension = (name) => {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || name.includes('/') || name.includes('\\') || hasControl(name)) return null;

  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : null;
};

const startsWith = (bytes, hex) => bytes.subarray(0, hex.length / 2).toString('hex') === hex;

const isPdf = (bytes) => /^%PDF-\d\.\d(?:\r|\n|$)/.test(bytes.subarray(0, 16).toString('latin1')) && /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'));

const isPng = (bytes) => {
  if (!startsWith(bytes, '89504e470d0a1a0a')) return false;

  let offset = 8;
  let hasImageData = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > bytes.length) return false;
    if (offset === 8 && (kind !== 'IHDR' || length !== 13 || !bytes.readUInt32BE(offset + 8) || !bytes.readUInt32BE(offset + 12))) return false;
    if (kind === 'IDAT') hasImageData = true;
    if (kind === 'IEND') return length === 0 && hasImageData && end === bytes.length;

    offset = end;
  }
  return false;
};

const isJpeg = (bytes) => bytes.length >= 6 && startsWith(bytes, 'ffd8ff') && bytes.subarray(-2).toString('hex') === 'ffd9';

const readText = (bytes) => {
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return value.trim() && !hasControl(value, true) ? value : null;
  } catch {
    return null;
  }
};

const looksLikePronto = (text) => /\bdelivery\s+order\b/i.test(text) && /\bDO\s*(?:#|no\.?\b|number\b)/i.test(text);

/** Checks comma-separated first record structure, not the document's business fields. */
const hasCsvRecord = (text) => {
  let columns = 1;
  let quoted = false;
  let fieldStart = true;
  let closedQuote = false;
  const input = text.trimStart();
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') index++;
        else {
          quoted = false;
          closedQuote = true;
        }
      }

      continue;
    }
    if (character === ',' || character === '\n' || character === '\r') {
      if (character !== ',') return columns > 1;

      columns++;
      fieldStart = true;
      closedQuote = false;
    } else if (character === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else {
      if (closedQuote || character === '"') return false;

      fieldStart = false;
    }
  }
  return !quoted && columns > 1;
};

const checkSize = (size) => {
  if (size === 0) return fail('EMPTY_FILE', 'This file is empty.');
  if (size > MAX_UPLOAD_BYTES) return fail('FILE_TOO_LARGE', 'The limit is 10 MB per file.', 413);

  return null;
};

/** Validates bytes without trusting client MIME metadata; returns metadata and the unchanged body or a safe error. */
export const inspectUpload = (fileName, bytes, requestedSource = 'AUTO') => {
  const extension = fileExtension(fileName);
  if (!extension) return fail('INVALID_FILENAME', 'Use a valid filename with a supported extension.');
  if (!Object.hasOwn(TYPES, extension)) return fail('UNSUPPORTED_FORMAT', 'Use PDF, PNG, JPG, JPEG, TXT, CSV, PRN or PRONTO.', 415);
  if (!SOURCE_TYPES.includes(requestedSource)) return fail('INVALID_SOURCE_TYPE', 'Select a supported document source.');
  if (!(bytes instanceof Uint8Array)) return fail('INVALID_FILE', 'A file is required.');

  const sizeError = checkSize(bytes.byteLength);
  if (sizeError) return sizeError;

  const body = Buffer.from(bytes);
  const type = TYPES[extension];
  let sourceType = type.sourceType;
  let valid;
  if (extension === 'pdf') valid = isPdf(body);
  else if (extension === 'png') valid = isPng(body);
  else if (extension === 'jpg' || extension === 'jpeg') valid = isJpeg(body);
  else {
    const value = readText(body);
    valid = value !== null && (extension !== 'csv' || hasCsvRecord(value));
    if (valid && extension === 'txt' && looksLikePronto(value)) sourceType = 'PRONTO';
  }
  if (!valid) return fail('INVALID_CONTENT', 'The file content does not match its format or the file is incomplete.');

  if (requestedSource !== 'AUTO') {
    const compatible = requestedSource === sourceType || (['TXT', 'PRONTO'].includes(sourceType) && ['TXT', 'PRONTO'].includes(requestedSource));
    if (!compatible) return fail('SOURCE_MISMATCH', 'The selected source does not match the file format.');

    sourceType = requestedSource;
  }

  return {
    body,
    fileName,
    extension,
    contentType: type.contentType,
    sourceType,
    sizeBytes: body.length,
    contentSha256: createHash('sha256').update(body).digest('hex')
  };
};

/** Reads one File after enforcing the size limit; no cloud or database access. */
export const readUpload = async (file, requestedSource = 'AUTO') => {
  if (!(file instanceof File)) return fail('INVALID_FILE', 'A file is required.');

  const sizeError = checkSize(file.size);
  if (sizeError) return sizeError;

  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return fail('FILE_READ_FAILED', 'The file could not be read. Try selecting it again.');
  }
  return inspectUpload(file.name, bytes, requestedSource);
};
