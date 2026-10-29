import { auditAction } from '@/lib/audit';
import { decrypt } from '@/lib/crypto';
import { deny, getUser, hasPermission, outranks } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => Response.json({ error: 'User not found' }, { status: 404 });

/** The user's rank, active state, roles and direct grants, plus how many (active) users hold the top role. */
const findTarget = async (sql, id) => {
  const [target] = await sql`
    WITH ranks AS (
      SELECT u.id, u.is_active, (SELECT max(r.priority) FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS priority FROM auth.users u
    ), top AS (SELECT max(priority) AS priority FROM auth.roles)
    SELECT t.id, t.is_active, t.priority, t.priority IS NOT NULL AND t.priority = top.priority AS is_administrator,
      ARRAY(SELECT ur.role_id FROM auth.user_roles ur WHERE ur.user_id = t.id) AS role_ids,
      ARRAY(SELECT up.permission_id FROM auth.user_permissions up WHERE up.user_id = t.id) AS permission_ids,
      (SELECT count(*)::int FROM ranks WHERE ranks.priority = top.priority) AS administrators,
      (SELECT count(*)::int FROM ranks WHERE ranks.priority = top.priority AND ranks.is_active) AS active_administrators
    FROM ranks t, top
    WHERE t.id = ${id}
  `;
  return target;
};

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'users.read') && user?.id !== id) return deny(user, { permission: 'users.read', resource: { table: 'auth.users', id } });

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
  const { name, isActive, roleIds, permissionIds } = body ?? {};
  if (body?.email !== undefined) return Response.json({ error: 'Email addresses cannot be changed' }, { status: 400 });
  if ([name, isActive, roleIds, permissionIds].every((value) => value === undefined)) return Response.json({ error: 'Nothing to update' }, { status: 400 });

  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (name !== undefined && (!trimmedName || trimmedName.length > 255)) return Response.json({ error: 'name is required and must be at most 255 characters' }, { status: 400 });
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
    isActive: hasPermission(user, 'users.edit.status') && !isSelf && below,
    access: hasPermission(user, 'users.edit.permissions') && !isSelf && below
  };
  if (
    (name !== undefined && !allowed.name) || (isActive !== undefined && !allowed.isActive)
    || ((roleIds !== undefined || permissionIds !== undefined) && !allowed.access)
  ) return deny(user, { type: 'users.update', resource: { table: 'auth.users', id } });

  const uniqueRoleIds = [...new Set(roleIds ?? [])];
  const uniquePermissionIds = [...new Set(permissionIds ?? [])];
  const [roles, permissions] = await Promise.all([
    sql`SELECT id, priority FROM auth.roles WHERE id = ANY(${uniqueRoleIds}::uuid[])`,
    sql`SELECT id, action_name FROM auth.permissions WHERE id = ANY(${uniquePermissionIds}::uuid[])`
  ]);
  if (roles.length !== uniqueRoleIds.length || permissions.length !== uniquePermissionIds.length) return Response.json({ error: 'One or more role or permission ids do not exist' }, { status: 400 });
  if (!roles.every((role) => outranks(user, role.priority))) return deny(user, { type: 'users.update', resource: { table: 'auth.users', id }, error: 'You can only assign roles below your own priority' });
  if (target.is_administrator && target.administrators <= 1 && roleIds !== undefined && !roles.some((role) => role.priority === user.top_priority))
    return Response.json({ error: 'This is the last Administrator, so the Administrator role cannot be removed from them' }, { status: 409 });
  if (target.is_administrator && target.is_active && target.active_administrators <= 1 && isActive === false)
    return Response.json({ error: 'This is the last active Administrator, so they cannot be deactivated' }, { status: 409 });
  if (!permissions.every((permission) => target.permission_ids.includes(permission.id) || hasPermission(user, permission.action_name)))
    return deny(user, { type: 'users.update', resource: { table: 'auth.users', id }, error: 'You can only grant permissions you hold yourself' });

  const queries = [];
  if (name !== undefined) queries.push(sql`UPDATE auth.users SET name = ${trimmedName} WHERE id = ${id}`);
  if (isActive !== undefined) queries.push(sql`UPDATE auth.users SET is_active = ${isActive} WHERE id = ${id}`);
  if (roleIds !== undefined)
    queries.push(sql`DELETE FROM auth.user_roles WHERE user_id = ${id}`, sql`INSERT INTO auth.user_roles (user_id, role_id) SELECT ${id}, unnest(${uniqueRoleIds}::uuid[])`);
  if (permissionIds !== undefined)
    queries.push(sql`DELETE FROM auth.user_permissions WHERE user_id = ${id}`, sql`INSERT INTO auth.user_permissions (user_id, permission_id) SELECT ${id}, unnest(${uniquePermissionIds}::uuid[])`);

  const diff = {
    ...(name !== undefined && { name: { redacted: true } }),
    ...(isActive !== undefined && { is_active: { from: target.is_active, to: isActive } }),
    ...(roleIds !== undefined && { role_ids: { from: target.role_ids, to: uniqueRoleIds } }),
    ...(permissionIds !== undefined && { permission_ids: { from: target.permission_ids, to: uniquePermissionIds } })
  };
  await sql.transaction([...queries, ...auditAction(sql, user, { type: 'users.update', action: 'USER_UPDATED', resource: { table: 'auth.users', id }, diff })]);
  return Response.json({
    id,
    ...(name !== undefined && { name: trimmedName }),
    ...(isActive !== undefined && { is_active: isActive }),
    ...(roleIds !== undefined && { role_ids: uniqueRoleIds }),
    ...(permissionIds !== undefined && { permission_ids: uniquePermissionIds })
  });
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [user, target] = await Promise.all([getUser(), findTarget(sql, id)]);
  if (!hasPermission(user, 'users.delete')) return deny(user, { permission: 'users.delete', resource: { table: 'auth.users', id } });
  if (!target) return notFound();
  if (user.id === id) return deny(user, { type: 'users.delete', resource: { table: 'auth.users', id }, error: 'You cannot delete your own account' });
  if (!outranks(user, target.priority)) return deny(user, { type: 'users.delete', resource: { table: 'auth.users', id }, error: 'You can only delete users below your own priority' });
  if (target.is_administrator && target.administrators <= 1) return Response.json({ error: 'This is the last Administrator and cannot be deleted' }, { status: 409 });

  try {
    await sql.transaction([
      sql`UPDATE observatory.flows SET status = 'abandoned', ended_at = now() WHERE status = 'open' AND id IN (SELECT flow_id FROM auth.sessions WHERE user_id = ${id})`,
      sql`DELETE FROM auth.users WHERE id = ${id}`,
      ...auditAction(sql, user, {
        type: 'users.delete',
        action: 'USER_DELETED',
        resource: { table: 'auth.users', id },
        diff: { is_active: { from: target.is_active }, role_ids: { from: target.role_ids }, permission_ids: { from: target.permission_ids } }
      })
    ]);
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error.code === '23503') return Response.json({ error: 'User is referenced by other records; deactivate them instead' }, { status: 409 });

    throw error;
  }
};
