import { neon } from '@neondatabase/serverless';
import { cookies } from 'next/headers.js';
import { argon2, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { cache } from 'react';
import { logAudit, startFlow } from './audit.js';
import { blindIndex, decrypt, encrypt } from './crypto.js';

export const SESSION_COOKIE = 'ovol_session';
export const PASSWORD_MAX_LENGTH = 256;

const SESSION_TTL_SECONDS = 12 * 60 * 60;
const INVITE_TTL_HOURS = 48;
const ARGON2 = { memory: 131072, passes: 3, parallelism: 1, tagLength: 32 };
const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Async due to slightly higher options (like 128MB memory etc.), this is to prevent potential blocking
const argon2Async = promisify(argon2);
const toB64 = (buffer) => buffer.toString('base64').replace(/=+$/, '');
const fail = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

/** SHA-256 of a session or invite token */
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

/** Hashes a password. Returns an encoded string */
export async function hashPassword(password) {
  const nonce = randomBytes(16);
  const hash = await argon2Async('argon2id', { message: password, nonce, ...ARGON2 });
  return `$argon2id$v=19$m=${ARGON2.memory},t=${ARGON2.passes},p=${ARGON2.parallelism}$${toB64(nonce)}$${toB64(hash)}`;
}

/** Verifies a password against a stored hash */
export async function verifyPassword(password, stored) {
  const match = PHC.exec(stored ?? '');
  if (!match) {
    await hashPassword(password);
    return { valid: false, rehash: false };
  }

  const [memory, passes, parallelism] = match.slice(1, 4).map(Number);
  const expected = Buffer.from(match[5], 'base64');
  try {
    const actual = await argon2Async('argon2id', { message: password, nonce: Buffer.from(match[4], 'base64'), memory, passes, parallelism, tagLength: expected.length });
    const valid = timingSafeEqual(actual, expected);
    return { valid, rehash: valid && (memory < ARGON2.memory || passes < ARGON2.passes || expected.length < ARGON2.tagLength) };
  } catch {
    return { valid: false, rehash: false };
  }
}

/** Starts a session for the user and sets its cookie; the session gets its own flow under `parentFlowId` */
export async function createSession(userId, { parentFlowId = null } = {}) {
  const token = randomBytes(32).toString('base64url');
  const sql = neon(process.env.DATABASE_URL);
  const flow = startFlow(sql, 'auth.session', { userId, parentFlowId });
  await sql.transaction([
    flow.query,
    sql`WITH expired AS (DELETE FROM auth.sessions WHERE user_id = ${userId} AND expires_at <= now() RETURNING flow_id), ended AS (UPDATE observatory.flows SET status = 'abandoned', ended_at = now() WHERE status = 'open' AND id IN (SELECT flow_id FROM expired)) INSERT INTO auth.sessions (token_hash, user_id, flow_id, expires_at) VALUES (${
      hashToken(token)
    }, ${userId}, ${flow.id}, now() + make_interval(secs => ${SESSION_TTL_SECONDS}))`,
    logAudit(sql, { flowId: flow.id, action: 'SESSION_ISSUED', userId, resource: { table: 'auth.users', id: userId } })
  ]);
  let cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS
  });
}

/** Resolves a raw cookie token to `{ id, user_id, flow_id }`. Returns null when the session is missing, expired or inactive */
export async function findSession(token) {
  if (!token) return null;

  const sql = neon(process.env.DATABASE_URL);
  const [row] = await sql`SELECT s.id, s.user_id, s.flow_id FROM auth.sessions s JOIN auth.users u ON u.id = s.user_id WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now() AND u.is_active AND u.password_hash <> ''`;
  return row ?? null;
}

/** Resolves a raw cookie token to its user ID. Returns null when the session is missing, expired or inactive */
export const findSessionUserId = async (token) => (await findSession(token))?.user_id ?? null;

/** Returns the signed-in user or null */
export const getCurrentUser = cache(async () => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const sql = neon(process.env.DATABASE_URL);
  const [user] = await sql`
    SELECT u.id, u.name, u.email_ciphertext, u.email_encrypted_dek,
      (
        SELECT json_build_object('id', r.id, 'name', r.name, 'priority', r.priority)
        FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id
        WHERE ur.user_id = u.id
        ORDER BY r.priority DESC, (SELECT count(*) FROM auth.role_permissions rp WHERE rp.role_id = r.id) DESC, r.name
        LIMIT 1
      ) AS primary_role
    FROM auth.sessions s JOIN auth.users u ON u.id = s.user_id
    WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now() AND u.is_active AND u.password_hash <> ''
  `;
  if (!user) return null;

  const { email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...rest } = user;
  return { ...rest, email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${user.id}`) };
});

const logInvite = ({ userId, inviteUrl, expiresAt }) => console.info(`[invite] Registration link for user ${userId}, valid until ${new Date(expiresAt).toISOString()}: ${inviteUrl}`);

/** Issues a new user invite for a user */
function newInvite(userId, baseUrl, onCreate = logInvite) {
  const token = randomBytes(32).toString('base64url');
  const inviteUrl = new URL(`/invite/${token}`, baseUrl).toString();
  return { tokenHash: hashToken(token), inviteUrl, onCreate: async (expiresAt) => onCreate({ userId, inviteUrl, expiresAt }) };
}

/** Creates a pending user from an email alone and returns. Returns a status (400 or 409) if the input is invalid */
export async function createInvitedUser({ email, name = null, isActive = true, roleIds = [], permissionIds = [], invitedBy = null, parentFlowId = null, baseUrl, onCreate }) {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const trimmedName = typeof name === 'string' && name.trim() ? name.trim() : null;

  if (!EMAIL.test(normalized) || normalized.length > 255) throw fail(400, 'A valid email is required');
  if (trimmedName && trimmedName.length > 255) throw fail(400, 'name must be at most 255 characters');
  if (typeof isActive !== 'boolean') throw fail(400, 'isActive must be a boolean');

  for (const ids of [roleIds, permissionIds]) {
    if (!Array.isArray(ids) || !ids.every((id) => UUID.test(id))) throw fail(400, 'roleIds and permissionIds must be arrays of UUIDs');
  }

  const sql = neon(process.env.DATABASE_URL);
  const id = randomUUID();
  const { ciphertext, encryptedDek } = encrypt(normalized, `auth.users.email:${id}`);
  const invite = newInvite(id, baseUrl, onCreate);
  const flow = startFlow(sql, 'users.invite', { userId: invitedBy, parentFlowId });
  try {
    const [, [user]] = await sql.transaction([
      flow.query,
      sql`WITH u AS (INSERT INTO auth.users (id, name, email_blind_index, email_ciphertext, email_encrypted_dek, is_active) VALUES (${id}, ${trimmedName}, ${
        blindIndex(normalized, 'auth.users.email')
      }, ${ciphertext}, ${encryptedDek}, ${isActive}) RETURNING id, name, is_active, created_at), ur AS (INSERT INTO auth.user_roles (user_id, role_id) SELECT u.id, unnest(${roleIds}::uuid[]) FROM u), up AS (INSERT INTO auth.user_permissions (user_id, permission_id) SELECT u.id, unnest(${permissionIds}::uuid[]) FROM u), i AS (INSERT INTO auth.user_invites (user_id, token_hash, created_by, flow_id, expires_at) SELECT u.id, ${invite.tokenHash}, ${invitedBy}, ${flow.id}, now() + make_interval(hours => ${INVITE_TTL_HOURS}) FROM u RETURNING expires_at) SELECT u.*, i.expires_at FROM u, i`,
      logAudit(sql, {
        flowId: flow.id,
        action: 'USER_INVITED',
        userId: invitedBy,
        resource: { table: 'auth.users', id },
        diff: { is_active: { to: isActive }, role_ids: { to: roleIds }, permission_ids: { to: permissionIds } }
      })
    ]);
    const { expires_at: expiresAt, ...rest } = user;
    await invite.onCreate(expiresAt);
    return { user: { ...rest, email: normalized, status: 'invited', role_ids: roleIds, permission_ids: permissionIds }, inviteUrl: invite.inviteUrl, expiresAt };
  } catch (error) {
    if (error.code === '23505') throw fail(409, 'A user with that email already exists');
    if (error.code === '23503') throw fail(400, 'One or more role or permission ids do not exist');

    throw error;
  }
}

/** Replaces an existing invite for a user who hasn't registered yet. The new link joins the user's invite flow */
export async function reissueInvite({ userId, invitedBy = null, parentFlowId = null, baseUrl, onCreate }) {
  if (!UUID.test(userId ?? '')) throw fail(404, 'User not found or already registered');

  const sql = neon(process.env.DATABASE_URL);
  const [pending] = await sql`SELECT (SELECT i.flow_id FROM auth.user_invites i WHERE i.user_id = u.id ORDER BY i.created_at DESC LIMIT 1) AS flow_id FROM auth.users u WHERE u.id = ${userId} AND COALESCE(u.password_hash, '') = ''`;
  if (!pending) throw fail(404, 'User not found or already registered');

  const invite = newInvite(userId, baseUrl, onCreate);
  const flow = pending.flow_id ? null : startFlow(sql, 'users.invite', { userId: invitedBy, parentFlowId });
  const flowId = pending.flow_id ?? flow.id;
  const results = await sql.transaction([
    ...(flow ? [flow.query] : []),
    sql`WITH target AS (SELECT id FROM auth.users WHERE id = ${userId} AND COALESCE(password_hash, '') = ''), expire AS (UPDATE auth.user_invites SET expires_at = now() WHERE user_id IN (SELECT id FROM target) AND used_at IS NULL AND expires_at > now()) INSERT INTO auth.user_invites (user_id, token_hash, created_by, flow_id, expires_at) SELECT id, ${invite.tokenHash}, ${invitedBy}, ${flowId}, now() + make_interval(hours => ${INVITE_TTL_HOURS}) FROM target RETURNING expires_at`,
    logAudit(sql, { flowId, action: 'INVITE_REISSUED', userId: invitedBy, resource: { table: 'auth.users', id: userId } })
  ]);
  const [row] = results.at(-2);
  if (!row) throw fail(404, 'User not found or already registered');

  await invite.onCreate(row.expires_at);
  return { inviteUrl: invite.inviteUrl, expiresAt: row.expires_at };
}
