import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE = /^[a-z][a-z0-9_-]*(\.[a-z0-9_*-]+)+$/;
const notFound = () => Response.json({ error: 'Permission not found' }, { status: 404 });

export const GET = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'permissions.read')) return deny(user);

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

/** Renaming needs both the old and new node held, so a rename can never widen anyone's access past the user's. */
export const PUT = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const body = await request.json().catch(() => null);
  const actionName = typeof body?.actionName === 'string' ? body.actionName.trim() : '';
  const { description } = body ?? {};

  if (!NODE.test(actionName) || actionName.length > 100) return Response.json({ error: 'actionName must look like "section.action" (lowercase, at most 100 characters)' }, { status: 400 });
  if (description !== null && typeof description !== 'string') return Response.json({ error: 'description must be a string or null' }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const [user, [current]] = await Promise.all([getUser(), sql`SELECT action_name FROM auth.permissions WHERE id = ${id}`]);
  if (!hasPermission(user, 'permissions.write')) return deny(user);
  if (!current) return notFound();
  if (!hasPermission(user, current.action_name) || !hasPermission(user, actionName)) return Response.json({ error: 'You can only rename permissions to and from nodes you hold' }, { status: 403 });

  try {
    const [permission] = await sql`UPDATE auth.permissions SET action_name = ${actionName}, description = ${description} WHERE id = ${id} RETURNING id, action_name, description`;
    return permission ? Response.json(permission) : notFound();
  } catch (error) {
    if (error.code === '23505') return Response.json({ error: 'That permission node is already registered' }, { status: 409 });

    throw error;
  }
};

export const DELETE = async (_request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return notFound();

  const user = await getUser();
  if (!hasPermission(user, 'permissions.write')) return deny(user);

  const sql = neon(process.env.DATABASE_URL);
  const rows = await sql`DELETE FROM auth.permissions WHERE id = ${id} RETURNING id`;
  return rows.length ? new Response(null, { status: 204 }) : notFound();
};
