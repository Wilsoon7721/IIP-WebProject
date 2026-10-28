import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE = /^[a-z][a-z0-9_-]*(\.[a-z0-9_*-]+)+$/;
const notFound = () => Response.json({ error: 'Permission not found' }, { status: 404 });

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'permissions.read')) return deny(user, { permission: 'permissions.read' });

  const sql = neon(process.env.DATABASE_URL);
  const [permission] = await sql`
    SELECT p.id, p.action_name, p.description,
      COALESCE((
        SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'priority', r.priority) ORDER BY r.priority DESC, r.name)
        FROM auth.role_permissions rp JOIN auth.roles r ON r.id = rp.role_id WHERE rp.permission_id = p.id
      ), '[]') AS roles,
      (SELECT count(*)::int FROM auth.user_permissions up WHERE up.permission_id = p.id) AS direct_grants
    FROM auth.permissions p
    WHERE p.id = ${id}
  `;
  return permission ? Response.json(permission) : notFound();
};

export const PUT = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const actionName = typeof body?.actionName === 'string' ? body.actionName.trim() : '';
  const { description } = body ?? {};

  if (!NODE.test(actionName) || actionName.length > 100) return Response.json({ error: 'actionName must look like "section.action" (lowercase, at most 100 characters)' }, { status: 400 });
  if (description !== undefined && description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string or null' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const [user, [current]] = await Promise.all([getUser(), sql`SELECT action_name, description FROM auth.permissions WHERE id = ${id}`]);
  if (!hasPermission(user, 'permissions.write')) return deny(user, { type: 'permissions.update', permission: 'permissions.write', resource: { table: 'auth.permissions', id } });
  if (!current) return notFound();
  if (!hasPermission(user, current.action_name) || !hasPermission(user, actionName)) return deny(user, { type: 'permissions.update', resource: { table: 'auth.permissions', id }, error: 'You can only rename permissions to and from nodes you hold' });

  const nextDescription = description === undefined ? current.description : description;

  try {
    const [[permission]] = await sql.transaction([
      sql`UPDATE auth.permissions SET action_name = ${actionName}, description = ${nextDescription} WHERE id = ${id} RETURNING id, action_name, description`,
      ...auditAction(sql, user, {
        type: 'permissions.update',
        action: 'PERMISSION_UPDATED',
        resource: { table: 'auth.permissions', id },
        diff: { action_name: { from: current.action_name, to: actionName }, description: { from: current.description, to: nextDescription } }
      })
    ]);
    return permission ? Response.json(permission) : notFound();
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'That permission node is already registered' }, { status: 409 });

    throw error;
  }
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [user, [permission]] = await Promise.all([
    getUser(),
    sql`SELECT p.action_name, p.description, ARRAY(SELECT rp.role_id FROM auth.role_permissions rp WHERE rp.permission_id = p.id) AS role_ids, ARRAY(SELECT up.user_id FROM auth.user_permissions up WHERE up.permission_id = p.id) AS user_ids FROM auth.permissions p WHERE p.id = ${id}`
  ]);
  if (!hasPermission(user, 'permissions.write')) return deny(user, { type: 'permissions.delete', permission: 'permissions.write', resource: { table: 'auth.permissions', id } });
  if (!permission) return notFound();
  if (!hasPermission(user, permission.action_name)) return deny(user, { type: 'permissions.delete', resource: { table: 'auth.permissions', id }, error: 'You can only delete permissions you hold yourself' });

  await sql.transaction([
    sql`DELETE FROM auth.permissions WHERE id = ${id}`,
    ...auditAction(sql, user, {
      type: 'permissions.delete',
      action: 'PERMISSION_DELETED',
      resource: { table: 'auth.permissions', id },
      diff: Object.fromEntries(Object.entries(permission).map(([field, value]) => [field, { from: value }]))
    })
  ]);
  return new Response(null, { status: 204 });
};
