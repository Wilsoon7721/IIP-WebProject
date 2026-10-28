import { reissueInvite } from '@/lib/auth';
import { blindIndex, decrypt, encrypt } from '@/lib/crypto';
import { deny, getUser, hasPermission, outranks } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const notFound = () => Response.json({ error: 'User not found' }, { status: 404 });

/** The user's id, highest role priority, direct permission ids and invite state */
const findTarget = async (sql, id) => {
  const [target] =
    await sql`SELECT u.id, (SELECT max(r.priority) FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS priority, ARRAY(SELECT up.permission_id FROM auth.user_permissions up WHERE up.user_id = u.id) AS permission_ids, u.password_hash IS NULL AS invited FROM auth.users u WHERE u.id = ${id}`;
  return target;
};

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'users.read') && user?.id !== id) return deny(user);

  const sql = neon(process.env.DATABASE_URL);
  const [record] = await sql`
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
  `;
  if (!record) return notFound();

  const { email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...profile } = record;
  return Response.json({ ...profile, email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${id}`) });
};

export const PATCH = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const { name, email, isActive, roleIds, permissionIds } = body ?? {};
  if ([name, email, isActive, roleIds, permissionIds].every((value) => value === undefined)) return Response.json({ error: 'Nothing to update' }, { status: 400 });

  const trimmedName = typeof name === 'string' ? name.trim() : '';
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (name !== undefined && (!trimmedName || trimmedName.length > 255)) return Response.json({ error: 'name is required and must be at most 255 characters' }, { status: 400 });
  if (email !== undefined && (!EMAIL.test(normalizedEmail) || normalizedEmail.length > 255)) return Response.json({ error: 'A valid email is required' }, { status: 400 });
  if (isActive !== undefined && typeof isActive !== 'boolean') return Response.json({ error: 'isActive must be a boolean' }, { status: 400 });

  for (const ids of [roleIds, permissionIds]) {
    if (ids !== undefined && (!Array.isArray(ids) || !ids.every((value) => UUID.test(value)))) return Response.json({ error: 'roleIds and permissionIds must be arrays of UUIDs' }, { status: 400 });
  }

  const sql = neon(process.env.DATABASE_URL);
  const [user, target] = await Promise.all([getUser(), findTarget(sql, id)]);
  if (!user) return deny(user);
  if (!target) return notFound();

  const isSelf = user.id === id;
  const below = outranks(user, target.priority);
  const allowed = {
    name: hasPermission(user, 'users.edit.name') && (isSelf || below),
    email: hasPermission(user, 'users.edit.email') && (isSelf || below),
    isActive: hasPermission(user, 'users.edit.status') && !isSelf && below,
    access: hasPermission(user, 'users.edit.permissions') && !isSelf && below
  };
  if (
    (name !== undefined && !allowed.name) || (email !== undefined && !allowed.email) || (isActive !== undefined && !allowed.isActive)
    || ((roleIds !== undefined || permissionIds !== undefined) && !allowed.access)
  ) return deny(user);

  const uniqueRoleIds = [...new Set(roleIds ?? [])];
  const uniquePermissionIds = [...new Set(permissionIds ?? [])];
  const [roles, permissions] = await Promise.all([
    sql`SELECT id, priority FROM auth.roles WHERE id = ANY(${uniqueRoleIds}::uuid[])`,
    sql`SELECT id, action_name FROM auth.permissions WHERE id = ANY(${uniquePermissionIds}::uuid[])`
  ]);
  if (roles.length !== uniqueRoleIds.length || permissions.length !== uniquePermissionIds.length) return Response.json({ error: 'One or more role or permission ids do not exist' }, { status: 400 });
  if (!roles.every((role) => outranks(user, role.priority))) return Response.json({ error: 'You can only assign roles below your own priority' }, { status: 403 });
  if (!permissions.every((permission) => target.permission_ids.includes(permission.id) || hasPermission(user, permission.action_name)))
    return Response.json({ error: 'You can only grant permissions you hold yourself' }, { status: 403 });

  const queries = [];
  if (name !== undefined) queries.push(sql`UPDATE auth.users SET name = ${trimmedName} WHERE id = ${id}`);
  if (email !== undefined) {
    const { ciphertext, encryptedDek } = encrypt(normalizedEmail, `auth.users.email:${id}`);
    queries.push(sql`UPDATE auth.users SET email_blind_index = ${blindIndex(normalizedEmail, 'auth.users.email')}, email_ciphertext = ${ciphertext}, email_encrypted_dek = ${encryptedDek} WHERE id = ${id}`);
  }
  if (isActive !== undefined) queries.push(sql`UPDATE auth.users SET is_active = ${isActive} WHERE id = ${id}`);
  if (roleIds !== undefined)
    queries.push(sql`DELETE FROM auth.user_roles WHERE user_id = ${id}`, sql`INSERT INTO auth.user_roles (user_id, role_id) SELECT ${id}, unnest(${uniqueRoleIds}::uuid[])`);
  if (permissionIds !== undefined)
    queries.push(sql`DELETE FROM auth.user_permissions WHERE user_id = ${id}`, sql`INSERT INTO auth.user_permissions (user_id, permission_id) SELECT ${id}, unnest(${uniquePermissionIds}::uuid[])`);

  try {
    await sql.transaction(queries);
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'A user with that email already exists' }, { status: 409 });

    throw error;
  }

  // A pending invite went to the old address, so replace it with a link for the new one.
  const invite = email !== undefined && target.invited ? await reissueInvite({ userId: id, invitedBy: user.id, baseUrl: process.env.APP_URL || new URL(request.url).origin }) : null;
  return Response.json({
    id,
    ...(name !== undefined && { name: trimmedName }),
    ...(email !== undefined && { email: normalizedEmail }),
    ...(isActive !== undefined && { is_active: isActive }),
    ...(roleIds !== undefined && { role_ids: uniqueRoleIds }),
    ...(permissionIds !== undefined && { permission_ids: uniquePermissionIds }),
    ...(invite && { invite_url: invite.inviteUrl, invite_expires_at: invite.expiresAt })
  });
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [user, target] = await Promise.all([getUser(), findTarget(sql, id)]);
  if (!hasPermission(user, 'users.delete')) return deny(user);
  if (!target) return notFound();
  if (user.id === id) return Response.json({ error: 'You cannot delete your own account' }, { status: 403 });
  if (!outranks(user, target.priority)) return Response.json({ error: 'You can only delete users below your own priority' }, { status: 403 });

  try {
    await sql`DELETE FROM auth.users WHERE id = ${id}`;
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error.code === '23503') return Response.json({ error: 'User is referenced by other records; deactivate them instead' }, { status: 409 });

    throw error;
  }
};
