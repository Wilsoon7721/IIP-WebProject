import { registerPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => Response.json({ error: 'Role not found' }, { status: 404 });

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [[role]] = await Promise.all([
    sql`
      SELECT r.id, r.name, r.description, r.priority,
        COALESCE((
          SELECT json_agg(json_build_object('id', p.id, 'action_name', p.action_name) ORDER BY p.action_name)
          FROM auth.role_permissions rp JOIN auth.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id
        ), '[]') AS permissions,
        (SELECT count(*)::int FROM auth.user_roles ur WHERE ur.role_id = r.id) AS user_count
      FROM auth.roles r
      WHERE r.id = ${id}
    `,
    registerPermission('roles:read', 'View roles and the permissions they grant')
  ]);
  return role ? Response.json(role) : notFound();
};

/** Replaces the role's name, description, priority and full permission set. */
export const PUT = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const { description, priority, permissionIds } = body ?? {};

  if (!name || name.length > 50) return Response.json({ error: 'name is required and must be at most 50 characters' }, { status: 400 });
  if (description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string or null' }, { status: 400 });
  if (!Number.isInteger(priority) || Math.abs(priority) > 2147483647) return Response.json({ error: 'priority must be an integer' }, { status: 400 });
  if (!Array.isArray(permissionIds) || !permissionIds.every((value) => UUID.test(value))) return Response.json({ error: 'permissionIds must be an array of UUIDs' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  try {
    await registerPermission('roles:write', 'Create, edit and delete roles');
    const [[role]] = await sql.transaction([
      sql`UPDATE auth.roles SET name = ${name}, description = ${description}, priority = ${priority} WHERE id = ${id} RETURNING id, name, description, priority`,
      sql`DELETE FROM auth.role_permissions WHERE role_id = ${id}`,
      sql`INSERT INTO auth.role_permissions (role_id, permission_id) SELECT r.id, unnest(${permissionIds}::uuid[]) FROM auth.roles r WHERE r.id = ${id}`
    ]);
    return role ? Response.json({ ...role, permission_ids: permissionIds }) : notFound();
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'A role with that name already exists' }, { status: 409 });
    if (error.code === '23503') return Response.json({ error: 'One or more permission ids do not exist' }, { status: 400 });

    throw error;
  }
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const sql = neon(process.env.DATABASE_URL);
  const [rows] = await Promise.all([
    sql`DELETE FROM auth.roles WHERE id = ${id} RETURNING id`,
    registerPermission('roles:write', 'Create, edit and delete roles')
  ]);
  return rows.length ? new Response(null, { status: 204 }) : notFound();
};
