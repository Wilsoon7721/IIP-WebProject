import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';
import { randomUUID } from 'node:crypto';

const NODE = /^[a-z][a-z0-9_-]*(\.[a-z0-9_*-]+)+$/;

export const GET = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'permissions.read')) return deny(user, { permission: 'permissions.read' });

  const sql = neon(process.env.DATABASE_URL);
  const permissions = await sql`
    SELECT p.id, p.action_name, p.description,
      COALESCE((
        SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'priority', r.priority) ORDER BY r.priority DESC, r.name)
        FROM auth.role_permissions rp JOIN auth.roles r ON r.id = rp.role_id WHERE rp.permission_id = p.id
      ), '[]') AS roles,
      (SELECT count(*)::int FROM auth.user_permissions up WHERE up.permission_id = p.id) AS direct_grants
    FROM auth.permissions p ORDER BY p.action_name
  `;
  return Response.json(permissions);
};

export const POST = async (request) => {
  const body = await request.json().catch(() => null);
  const actionName = typeof body?.actionName === 'string' ? body.actionName.trim() : '';
  const { description = null } = body ?? {};

  if (!NODE.test(actionName) || actionName.length > 100) return Response.json({ error: 'actionName must look like "section.action" (lowercase, at most 100 characters)' }, { status: 400 });
  if (description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string' }, { status: 400 });

  const user = await getUser();
  if (!hasPermission(user, 'permissions.write')) return deny(user, { type: 'permissions.create', permission: 'permissions.write' });

  const sql = neon(process.env.DATABASE_URL);
  try {
    const id = randomUUID();
    const [[permission]] = await sql.transaction([
      sql`INSERT INTO auth.permissions (id, action_name, description) VALUES (${id}, ${actionName}, ${description}) RETURNING id, action_name, description`,
      ...auditAction(sql, user, { type: 'permissions.create', action: 'PERMISSION_CREATED', resource: { table: 'auth.permissions', id }, diff: { action_name: { to: actionName }, description: { to: description } } })
    ]);
    return Response.json(permission, { status: 201 });
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'That permission node is already registered' }, { status: 409 });

    throw error;
  }
};
