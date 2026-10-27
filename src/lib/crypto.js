import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const KEK_VERSION = 'v1';
const KEKS = { v1: 'PII_KEK' };

function readKey(name) {
  const hex = process.env[name] ?? '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`${name} must be a 32-byte key as 64 hex characters`);

  return Buffer.from(hex, 'hex');
}

/** AES-256-GCM, packed as base64(iv | tag | ciphertext); `context` is bound in as AAD. */
function seal(key, plaintext, context) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function unseal(key, sealed, context) {
  const data = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)).setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
}

/** Peppered HMAC-SHA256 for exact-match lookups; `purpose` keeps indexes of different fields unrelated. */
export function blindIndex(value, purpose) {
  return createHmac('sha256', readKey('PII_BLIND_INDEX_PEPPER')).update(`${purpose}\0${value}`).digest('hex');
}

/** Envelope-encrypts with a fresh DEK; `context` (e.g. table, column and row id) must match on decrypt. */
export function encrypt(value, context) {
  const dek = randomBytes(32);
  return {
    ciphertext: seal(dek, Buffer.from(value, 'utf8'), context),
    encryptedDek: `${KEK_VERSION}:${seal(readKey(KEKS[KEK_VERSION]), dek, context)}`
  };
}

export function decrypt({ ciphertext, encryptedDek }, context) {
  const [version, sealedDek] = encryptedDek.split(':');
  if (!KEKS[version]) throw new Error(`Unknown KEK version "${version}"`);

  const dek = unseal(readKey(KEKS[version]), sealedDek, context);
  return unseal(dek, ciphertext, context).toString('utf8');
}
