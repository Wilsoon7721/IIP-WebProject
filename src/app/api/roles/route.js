import { registerPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = async () => {
  await connection();
  const sql = neon(process.env.DATABASE_URL);
  const [roles] = await Promise.all([
    sql`
      SELECT r.id, r.name, r.description, r.priority,
        COALESCE((
          SELECT json_agg(json_build_object('id', p.id, 'action_name', p.action_name) ORDER BY p.action_name)
          FROM auth.role_permissions rp JOIN auth.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id
        ), '[]') AS permissions,
        (SELECT count(*)::int FROM auth.user_roles ur WHERE ur.role_id = r.id) AS user_count
      FROM auth.roles r ORDER BY r.priority DESC, r.name
    `,
    registerPermission('roles:read', 'View roles and the permissions they grant')
  ]);
  return Response.json(roles);
};

export const POST = async (request) => {
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const { description = null, priority, permissionIds = [] } = body ?? {};

  if (!name || name.length > 50) return Response.json({ error: 'name is required and must be at most 50 characters' }, { status: 400 });
  if (description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string' }, { status: 400 });
  if (!Number.isInteger(priority) || Math.abs(priority) > 2147483647) return Response.json({ error: 'priority must be an integer' }, { status: 400 });
  if (!Array.isArray(permissionIds) || !permissionIds.every((id) => UUID.test(id))) return Response.json({ error: 'permissionIds must be an array of UUIDs' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  try {
    const [[role]] = await Promise.all([
      sql`
        WITH r AS (INSERT INTO auth.roles (name, description, priority) VALUES (${name}, ${description}, ${priority}) RETURNING id, name, description, priority),
        rp AS (INSERT INTO auth.role_permissions (role_id, permission_id) SELECT r.id, unnest(${permissionIds}::uuid[]) FROM r)
        SELECT * FROM r
      `,
      registerPermission('roles:write', 'Create, edit and delete roles')
    ]);
    return Response.json({ ...role, permission_ids: permissionIds }, { status: 201 });
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'A role with that name already exists' }, { status: 409 });
    if (error.code === '23503') return Response.json({ error: 'One or more permission ids do not exist' }, { status: 400 });

    throw error;
  }
};
