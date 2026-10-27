import { blindIndex, decrypt, encrypt } from '@/lib/crypto';
import { registerPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';
import { argon2, randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ARGON2 = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

const argon2Async = promisify(argon2);
const toB64 = (buffer) => buffer.toString('base64').replace(/=+$/, '');

/** Argon2id with OWASP's baseline cost, encoded as a standard PHC string. */
const hashPassword = async (password) => {
  const nonce = randomBytes(16);
  const hash = await argon2Async('argon2id', { message: password, nonce, ...ARGON2 });
  return `$argon2id$v=19$m=${ARGON2.memory},t=${ARGON2.passes},p=${ARGON2.parallelism}$${toB64(nonce)}$${toB64(hash)}`;
};

const withEmail = ({ email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...user }) => ({ ...user, email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${user.id}`) });

export const GET = async () => {
  await connection();
  const sql = neon(process.env.DATABASE_URL);
  const [users] = await Promise.all([
    sql`
      SELECT u.id, u.name, u.email_ciphertext, u.email_encrypted_dek, u.is_active, u.created_at,
        (
          SELECT json_build_object('id', r.id, 'name', r.name, 'priority', r.priority)
          FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id
          WHERE ur.user_id = u.id
          ORDER BY r.priority DESC, (SELECT count(*) FROM auth.role_permissions rp WHERE rp.role_id = r.id) DESC, r.name
          LIMIT 1
        ) AS primary_role,
        COALESCE((
          SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'priority', r.priority) ORDER BY r.priority DESC, r.name)
          FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id
        ), '[]') AS roles,
        COALESCE((
          SELECT json_agg(json_build_object('id', p.id, 'action_name', p.action_name) ORDER BY p.action_name)
          FROM auth.user_permissions up JOIN auth.permissions p ON p.id = up.permission_id WHERE up.user_id = u.id
        ), '[]') AS permissions
      FROM auth.users u
      ORDER BY u.created_at DESC
    `,
    registerPermission('users:read', 'View users and their access')
  ]);
  return Response.json(users.map(withEmail));
};

export const POST = async (request) => {
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const { password, isActive = true, roleIds = [], permissionIds = [] } = body ?? {};

  if (!name || name.length > 255) return Response.json({ error: 'name is required and must be at most 255 characters' }, { status: 400 });
  if (!EMAIL.test(email) || email.length > 255) return Response.json({ error: 'A valid email is required' }, { status: 400 });
  if (typeof password !== 'string' || password.length < 12) return Response.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
  if (typeof isActive !== 'boolean') return Response.json({ error: 'isActive must be a boolean' }, { status: 400 });

  for (const ids of [roleIds, permissionIds]) {
    if (!Array.isArray(ids) || !ids.every((id) => UUID.test(id))) return Response.json({ error: 'roleIds and permissionIds must be arrays of UUIDs' }, { status: 400 });
  }

  const sql = neon(process.env.DATABASE_URL);
  try {
    const [passwordHash] = await Promise.all([hashPassword(password), registerPermission('users:write', 'Create, edit and delete users')]);
    const id = randomUUID();
    const { ciphertext, encryptedDek } = encrypt(email, `auth.users.email:${id}`);
    const [user] = await sql`
      WITH u AS (
        INSERT INTO auth.users (id, name, email_blind_index, email_ciphertext, email_encrypted_dek, password_hash, is_active)
        VALUES (${id}, ${name}, ${blindIndex(email, 'auth.users.email')}, ${ciphertext}, ${encryptedDek}, ${passwordHash}, ${isActive})
        RETURNING id, name, is_active, created_at
      ),
      ur AS (INSERT INTO auth.user_roles (user_id, role_id) SELECT u.id, unnest(${roleIds}::uuid[]) FROM u),
      up AS (INSERT INTO auth.user_permissions (user_id, permission_id) SELECT u.id, unnest(${permissionIds}::uuid[]) FROM u)
      SELECT * FROM u
    `;
    return Response.json({ ...user, email, role_ids: roleIds, permission_ids: permissionIds }, { status: 201 });
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'A user with that email already exists' }, { status: 409 });
    if (error.code === '23503') return Response.json({ error: 'One or more role or permission ids do not exist' }, { status: 400 });

    throw error;
  }
};
