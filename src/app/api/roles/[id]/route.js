import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission, outranks } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => Response.json({ error: 'Role not found' }, { status: 404 });

/** The role's fields and permission ids, the highest priority among other roles, and whether active users hold this role or that top priority */
const findRole = async (sql, id) => {
  const [role] = await sql`
    SELECT r.id, r.name, r.description, r.priority, ARRAY(SELECT rp.permission_id FROM auth.role_permissions rp WHERE rp.role_id = r.id) AS permission_ids,
      others.top AS others_top,
      EXISTS (SELECT 1 FROM auth.user_roles ur JOIN auth.users u ON u.id = ur.user_id WHERE ur.role_id = r.id AND u.is_active) AS held,
      EXISTS (SELECT 1 FROM auth.user_roles ur JOIN auth.roles o ON o.id = ur.role_id JOIN auth.users u ON u.id = ur.user_id WHERE o.id <> r.id AND o.priority = others.top AND u.is_active) AS others_top_held
    FROM auth.roles r, LATERAL (SELECT max(o.priority) AS top FROM auth.roles o WHERE o.id <> r.id) others
    WHERE r.id = ${id}
  `;
  return role;
};

const keepsAdministrator = (role, priority) => (priority !== null && (role.others_top === null || priority >= role.others_top) && role.held) || (role.others_top !== null && (priority === null || role.others_top >= priority) && role.others_top_held);

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'roles.read')) return deny(user, { permission: 'roles.read', resource: { table: 'auth.roles', id } });

  const sql = neon(process.env.DATABASE_URL);
  const [role] = await sql`
    SELECT r.id, r.name, r.description, r.priority,
      COALESCE((
        SELECT json_agg(json_build_object('id', p.id, 'action_name', p.action_name) ORDER BY p.action_name)
        FROM auth.role_permissions rp JOIN auth.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id
      ), '[]') AS permissions,
      (SELECT count(*)::int FROM auth.user_roles ur WHERE ur.role_id = r.id) AS user_count
    FROM auth.roles r
    WHERE r.id = ${id}
  `;
  return role ? Response.json(role) : notFound();
};

/** Partial update; each field present is checked against its own roles.edit.<field> node. */
export const PATCH = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const { name, description, priority, permissionIds } = body ?? {};
  if ([name, description, priority, permissionIds].every((value) => value === undefined)) return Response.json({ error: 'Nothing to update' }, { status: 400 });

  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (name !== undefined && (!trimmedName || trimmedName.length > 50)) return Response.json({ error: 'name is required and must be at most 50 characters' }, { status: 400 });
  if (description !== undefined && description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string or null' }, { status: 400 });
  if (priority !== undefined && (!Number.isInteger(priority) || Math.abs(priority) > 2147483647)) return Response.json({ error: 'priority must be an integer' }, { status: 400 });
  if (permissionIds !== undefined && (!Array.isArray(permissionIds) || !permissionIds.every((value) => UUID.test(value)))) return Response.json({ error: 'permissionIds must be an array of UUIDs' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const [user, role] = await Promise.all([getUser(), findRole(sql, id)]);
  const fields = { name, description, priority, permissions: permissionIds };
  const missing = Object.entries(fields).find(([field, value]) => value !== undefined && !hasPermission(user, `roles.edit.${field}`));
  if (!user || missing) return deny(user, { type: 'roles.update', permission: `roles.edit.${missing?.[0]}`, resource: { table: 'auth.roles', id } });
  if (!role) return notFound();
  if (!outranks(user, role.priority)) return deny(user, { type: 'roles.update', resource: { table: 'auth.roles', id }, error: 'You can only edit roles below your own priority' });
  if (priority !== undefined && !outranks(user, priority)) return deny(user, { type: 'roles.update', resource: { table: 'auth.roles', id }, error: 'Priority must be below your own' });
  if (priority !== undefined && keepsAdministrator(role, role.priority) && !keepsAdministrator(role, priority))
    return Response.json({ error: `No active user would hold the top priority, so this role can't go below ${role.others_top}` }, { status: 409 });

  const uniquePermissionIds = [...new Set(permissionIds ?? [])];
  const permissions = await sql`SELECT id, action_name FROM auth.permissions WHERE id = ANY(${uniquePermissionIds}::uuid[])`;
  if (permissions.length !== uniquePermissionIds.length) return Response.json({ error: 'One or more permission ids do not exist' }, { status: 400 });
  if (!permissions.every((permission) => role.permission_ids.includes(permission.id) || hasPermission(user, permission.action_name)))
    return deny(user, { type: 'roles.update', resource: { table: 'auth.roles', id }, error: 'You can only grant permissions you hold yourself' });

  const queries = [];
  if (name !== undefined) queries.push(sql`UPDATE auth.roles SET name = ${trimmedName} WHERE id = ${id}`);
  if (description !== undefined) queries.push(sql`UPDATE auth.roles SET description = ${description || null} WHERE id = ${id}`);
  if (priority !== undefined) queries.push(sql`UPDATE auth.roles SET priority = ${priority} WHERE id = ${id}`);
  if (permissionIds !== undefined)
    queries.push(sql`DELETE FROM auth.role_permissions WHERE role_id = ${id}`, sql`INSERT INTO auth.role_permissions (role_id, permission_id) SELECT ${id}, unnest(${uniquePermissionIds}::uuid[])`);

  const diff = {
    ...(name !== undefined && { name: { from: role.name, to: trimmedName } }),
    ...(description !== undefined && { description: { from: role.description, to: description || null } }),
    ...(priority !== undefined && { priority: { from: role.priority, to: priority } }),
    ...(permissionIds !== undefined && { permission_ids: { from: role.permission_ids, to: uniquePermissionIds } })
  };
  try {
    await sql.transaction([...queries, ...auditAction(sql, user, { type: 'roles.update', action: 'ROLE_UPDATED', resource: { table: 'auth.roles', id }, diff })]);
    return Response.json({
      id,
      ...(name !== undefined && { name: trimmedName }),
      ...(description !== undefined && { description: description || null }),
      ...(priority !== undefined && { priority }),
      ...(permissionIds !== undefined && { permission_ids: uniquePermissionIds })
    });
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'A role with that name already exists' }, { status: 409 });

    throw error;
  }
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [user, role] = await Promise.all([getUser(), findRole(sql, id)]);
  if (!hasPermission(user, 'roles.delete')) return deny(user, { permission: 'roles.delete', resource: { table: 'auth.roles', id } });
  if (!role) return notFound();
  if (!outranks(user, role.priority)) return deny(user, { type: 'roles.delete', resource: { table: 'auth.roles', id }, error: 'You can only delete roles below your own priority' });
  if (keepsAdministrator(role, role.priority) && !keepsAdministrator(role, null)) return Response.json({ error: 'No active user would hold the top priority without this role, so it cannot be deleted' }, { status: 409 });

  await sql.transaction([
    sql`DELETE FROM auth.roles WHERE id = ${id}`,
    ...auditAction(sql, user, {
      type: 'roles.delete',
      action: 'ROLE_DELETED',
      resource: { table: 'auth.roles', id },
      diff: { name: { from: role.name }, priority: { from: role.priority }, permission_ids: { from: role.permission_ids } }
    })
  ]);
  return new Response(null, { status: 204 });
};
