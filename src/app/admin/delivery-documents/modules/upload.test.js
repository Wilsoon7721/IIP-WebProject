import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectUpload, MAX_UPLOAD_BYTES, readUpload } from './upload.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0mwAAAAASUVORK5CYII=', 'base64');
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\nendobj\n%%EOF\n');
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const pronto = Buffer.from('Delivery Order\tOVOL\r\nDO # : 00123\r\nProduct Code\tQty\f');
const csv = Buffer.from('DO,Customer,Weight\r\n00123,"Example, Ltd",12');
const plain = Buffer.from('A delivery note with ordinary text.');

const cases = [
  ['delivery.PDF', pdf, 'PDF', 'application/pdf'],
  ['image.PNG', png, 'IMAGE', 'image/png'],
  ['scan.JPG', jpeg, 'IMAGE', 'image/jpeg'],
  ['scan.jpeg', jpeg, 'IMAGE', 'image/jpeg'],
  ['raw.txt', pronto, 'PRONTO', 'text/plain'],
  ['raw.PRN', pronto, 'PRONTO', 'text/plain'],
  ['raw.pronto', pronto, 'PRONTO', 'text/plain'],
  ['ordinary.txt', plain, 'TXT', 'text/plain'],
  ['data.csv', csv, 'CSV', 'text/csv']
];

for (const [name, bytes, source, mime] of cases)
  test(`accepts ${name} with canonical metadata`, () => {
    const result = inspectUpload(name, bytes);
    assert.equal(result.error, undefined);
    assert.equal(result.fileName, name);
    assert.equal(result.sourceType, source);
    assert.equal(result.contentType, mime);
    assert.equal(result.sizeBytes, bytes.length);
    assert.match(result.contentSha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(result.body, bytes);
  });

test('ignores untrusted browser MIME type', async () => {
  const result = await readUpload(new File([pdf], 'scan.pdf', { type: 'text/plain' }));
  assert.equal(result.contentType, 'application/pdf');
});

test('detects renamed duplicates and changed content', () => {
  const one = inspectUpload('one.txt', Buffer.from('abc'));
  const two = inspectUpload('copy.txt', Buffer.from('abc'));
  const changed = inspectUpload('one.txt', Buffer.from('abd'));
  assert.equal(one.contentSha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(one.contentSha256, two.contentSha256);
  assert.notEqual(one.contentSha256, changed.contentSha256);
});

test('accepts UTF-8 with BOM, Unicode and line breaks', () => assert.equal(inspectUpload('input.txt', Buffer.from('\uFEFFDelivery café\r\n\tForm\f')).sourceType, 'TXT'));

test('accepts CSV quoted commas, escaped quotes and multiline fields', () => {
  assert.equal(inspectUpload('input.csv', Buffer.from('"DO","customer, ""name"""\r\n001,Example')).sourceType, 'CSV');
  assert.equal(inspectUpload('input.csv', Buffer.from('"first\nfield",second\n1,2')).sourceType, 'CSV');
});

test('supports compatible manual text source selection', () => {
  assert.equal(inspectUpload('raw.txt', plain, 'PRONTO').sourceType, 'PRONTO');
  assert.equal(inspectUpload('raw.txt', pronto, 'TXT').sourceType, 'TXT');
});

const invalid = [
  ['unknown.exe', plain, 'UNSUPPORTED_FORMAT'],
  ['not-a-file', plain, 'INVALID_FILENAME'],
  ['../data.txt', plain, 'INVALID_FILENAME'],
  ['..\\data.txt', plain, 'INVALID_FILENAME'],
  ['bad\nname.txt', plain, 'INVALID_FILENAME'],
  [`${'a'.repeat(252)}.txt`, plain, 'INVALID_FILENAME'],
  ['empty.txt', Buffer.alloc(0), 'EMPTY_FILE'],
  ['empty-text.txt', Buffer.from(' \r\n\t'), 'INVALID_CONTENT'],
  ['binary.txt', Buffer.from([65, 0, 66]), 'INVALID_CONTENT'],
  ['binary.txt', Buffer.from([0xc3, 0x28]), 'INVALID_CONTENT'],
  ['control.txt', Buffer.from([65, 27, 66]), 'INVALID_CONTENT'],
  ['bad.pdf', plain, 'INVALID_CONTENT'],
  ['bad.pdf', Buffer.from('%PDF-1.4\n'), 'INVALID_CONTENT'],
  ['bad.png', png.subarray(0, -5), 'INVALID_CONTENT'],
  ['bad.jpg', jpeg.subarray(0, -2), 'INVALID_CONTENT'],
  ['bad.csv', Buffer.from('not a comma separated record'), 'INVALID_CONTENT'],
  ['bad.csv', Buffer.from('"unclosed,field'), 'INVALID_CONTENT'],
  ['bad.csv', Buffer.from('"closed"x,field'), 'INVALID_CONTENT'],
  ['blank.csv', Buffer.alloc(0), 'EMPTY_FILE']
];

for (const [name, bytes, code] of invalid)
  test(`rejects ${name}: ${code}`, () => {
    const result = inspectUpload(name, bytes);
    assert.equal(result.error.code, code);
    assert.equal(result.body, undefined);
  });

test('rejects invalid or incompatible source selection', () => {
  assert.equal(inspectUpload('scan.png', png, 'CSV').error.code, 'SOURCE_MISMATCH');
  assert.equal(inspectUpload('raw.txt', plain, 'UNRECOGNISED').error.code, 'INVALID_SOURCE_TYPE');
});

test('checks bytes throughout text, not just the first 4096 bytes', () => {
  const bytes = Buffer.concat([Buffer.alloc(5000, 65), Buffer.from([0])]);
  assert.equal(inspectUpload('binary.txt', bytes).error.code, 'INVALID_CONTENT');
});

test('accepts exactly 10 MiB and rejects larger input', () => {
  const bytes = Buffer.alloc(MAX_UPLOAD_BYTES, 65);
  assert.equal(inspectUpload('limit.txt', bytes).sizeBytes, MAX_UPLOAD_BYTES);
  const rejected = inspectUpload('oversized.txt', Buffer.alloc(MAX_UPLOAD_BYTES + 1));
  assert.equal(rejected.error.code, 'FILE_TOO_LARGE');
  assert.equal(rejected.error.status, 413);
});

test('rejects a missing File or invalid byte input', async () => {
  assert.equal((await readUpload(null)).error.code, 'INVALID_FILE');
  assert.equal(inspectUpload('file.txt', 'text').error.code, 'INVALID_FILE');
});

test('handles failed File reads and skips reading oversized files', async () => {
  const broken = new File([plain], 'broken.txt');
  broken.arrayBuffer = async () => {
    throw new Error('Synthetic read failure');
  };
  assert.equal((await readUpload(broken)).error.code, 'FILE_READ_FAILED');
  const oversized = new File([Buffer.alloc(MAX_UPLOAD_BYTES + 1)], 'large.txt');
  oversized.arrayBuffer = async () => assert.fail('Oversized file should not be read');
  assert.equal((await readUpload(oversized)).error.code, 'FILE_TOO_LARGE');
});
