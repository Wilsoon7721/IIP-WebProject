import { blindIndex, decrypt, encrypt } from '@/lib/crypto';
import { registerPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const notFound = () => Response.json({ error: 'User not found' }, { status: 404 });

const withEmail = ({ email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...user }) => ({ ...user, email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${user.id}`) });

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [[user]] = await Promise.all([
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
      WHERE u.id = ${id}
    `,
    registerPermission('users:read', 'View users and their access')
  ]);
  return user ? Response.json(withEmail(user)) : notFound();
};

/** Replaces the user's name, email, status, roles and direct permissions; passwords are not changed here. */
export const PUT = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const { isActive, roleIds, permissionIds } = body ?? {};

  if (!name || name.length > 255) return Response.json({ error: 'name is required and must be at most 255 characters' }, { status: 400 });
  if (!EMAIL.test(email) || email.length > 255) return Response.json({ error: 'A valid email is required' }, { status: 400 });
  if (typeof isActive !== 'boolean') return Response.json({ error: 'isActive must be a boolean' }, { status: 400 });

  for (const ids of [roleIds, permissionIds]) {
    if (!Array.isArray(ids) || !ids.every((value) => UUID.test(value))) return Response.json({ error: 'roleIds and permissionIds must be arrays of UUIDs' }, { status: 400 });
  }

  const sql = neon(process.env.DATABASE_URL);
  try {
    await registerPermission('users:write', 'Create, edit and delete users');
    const { ciphertext, encryptedDek } = encrypt(email, `auth.users.email:${id}`);
    const [[user]] = await sql.transaction([
      sql`
        UPDATE auth.users
        SET name = ${name}, email_blind_index = ${blindIndex(email, 'auth.users.email')}, email_ciphertext = ${ciphertext}, email_encrypted_dek = ${encryptedDek}, is_active = ${isActive}
        WHERE id = ${id}
        RETURNING id, name, is_active, created_at
      `,
      sql`DELETE FROM auth.user_roles WHERE user_id = ${id}`,
      sql`INSERT INTO auth.user_roles (user_id, role_id) SELECT u.id, unnest(${roleIds}::uuid[]) FROM auth.users u WHERE u.id = ${id}`,
      sql`DELETE FROM auth.user_permissions WHERE user_id = ${id}`,
      sql`INSERT INTO auth.user_permissions (user_id, permission_id) SELECT u.id, unnest(${permissionIds}::uuid[]) FROM auth.users u WHERE u.id = ${id}`
    ]);
    return user ? Response.json({ ...user, email, role_ids: roleIds, permission_ids: permissionIds }) : notFound();
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'A user with that email already exists' }, { status: 409 });
    if (error.code === '23503') return Response.json({ error: 'One or more role or permission ids do not exist' }, { status: 400 });

    throw error;
  }
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  try {
    const [rows] = await Promise.all([
      sql`DELETE FROM auth.users WHERE id = ${id} RETURNING id`,
      registerPermission('users:write', 'Create, edit and delete users')
    ]);
    return rows.length ? new Response(null, { status: 204 }) : notFound();
  } catch (error) {
    if (error.code === '23503') return Response.json({ error: 'User is referenced by other records; deactivate them instead' }, { status: 409 });

    throw error;
  }
};
