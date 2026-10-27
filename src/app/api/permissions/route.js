import { registerPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const NODE = /^[a-z][a-z0-9_-]*(:[a-z0-9_*-]+)+$/;

export const GET = async () => {
  await connection();
  const sql = neon(process.env.DATABASE_URL);
  const [permissions] = await Promise.all([
    sql`
      SELECT p.id, p.action_name, p.description,
        COALESCE((
          SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'priority', r.priority) ORDER BY r.priority DESC, r.name)
          FROM auth.role_permissions rp JOIN auth.roles r ON r.id = rp.role_id WHERE rp.permission_id = p.id
        ), '[]') AS roles,
        (SELECT count(*)::int FROM auth.user_permissions up WHERE up.permission_id = p.id) AS direct_grants
      FROM auth.permissions p ORDER BY p.action_name
    `,
    registerPermission('permissions:read', 'View registered permissions')
  ]);
  return Response.json(permissions);
};

export const POST = async (request) => {
  const body = await request.json().catch(() => null);
  const actionName = typeof body?.actionName === 'string' ? body.actionName.trim() : '';
  const { description = null } = body ?? {};

  if (!NODE.test(actionName) || actionName.length > 100) return Response.json({ error: 'actionName must look like "section:action" (lowercase, at most 100 characters)' }, { status: 400 });
  if (description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  try {
    const [[permission]] = await Promise.all([
      sql`INSERT INTO auth.permissions (action_name, description) VALUES (${actionName}, ${description}) RETURNING id, action_name, description`,
      registerPermission('permissions:write', 'Register, edit and delete permissions')
    ]);
    return Response.json(permission, { status: 201 });
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'That permission node is already registered' }, { status: 409 });

    throw error;
  }
};
