import { auditAction } from '@/lib/audit';
import { findSession, SESSION_COOKIE } from '@/lib/auth';
import { grants } from '@/lib/permission-nodes';
import { neon } from '@neondatabase/serverless';
import { cookies, headers } from 'next/headers';
import { forbidden, unauthorized } from 'next/navigation';
import { cache } from 'react';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const hasPermission = (user, node) => Boolean(user?.permissions.some((held) => grants(held, node)));
/** For pages: shows the 401 page when signed out and the 403 page when `node` isn't held */
export const requirePermission = (user, node) => {
  if (!user) unauthorized();
  if (!hasPermission(user, node)) forbidden();
};

export const isAdministrator = (user) => user?.priority != null && user.priority === user.top_priority;

/** Checks if the user's highest role outranks a given priority. Administrators also manage their own rank. */
export const outranks = (user, priority) => (user?.priority ?? -Infinity) > (priority ?? -Infinity) || (isAdministrator(user) && priority === user.priority);

/** 401 when signed out. 403 logged as PERMISSION_DENIED in a failed `type` flow, naming the `permission` it needed */
export const deny = async (user, { type, permission = null, resource = null, error = 'You do not have permission to do that.' } = {}) => {
  if (!user) return Response.json({ error: 'Please sign in to continue.' }, { status: 401 });

  const sql = neon(process.env.DATABASE_URL);
  const diff = { reason: { to: error }, ...(permission && { permission: { to: permission } }) };
  await sql.transaction(auditAction(sql, user, { type: type ?? permission ?? 'unknown', action: 'PERMISSION_DENIED', resource, diff, status: 'failed', outcome: 'denied' }));
  return Response.json({ error }, { status: 403 });
};

/** The signed-in active user with their roles' top priority and permissions; `parent_flow_id` is where their actions' flows nest */
export const getUser = cache(async () => {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const session = await findSession(cookieStore.get(SESSION_COOKIE)?.value);
  if (!session) return null;

  // A dialog's `x-flow-id` is registered on first use and only honoured when it belongs to this user.
  const clientFlowId = UUID.test(headerStore.get('x-flow-id') ?? '') ? headerStore.get('x-flow-id') : null;
  const sql = neon(process.env.DATABASE_URL);
  const [user] = await sql`
    WITH client AS (
      INSERT INTO observatory.flows (id, type, origin, user_id, parent_flow_id) SELECT ${clientFlowId}::uuid, 'client', 'client', ${session.user_id}, ${session.flow_id}
      WHERE ${clientFlowId}::uuid IS NOT NULL ON CONFLICT (id) DO NOTHING RETURNING id
    )
    SELECT u.id, (SELECT max(r.priority) FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS priority, (SELECT max(priority) FROM auth.roles) AS top_priority,
      ARRAY(
        SELECT p.action_name FROM auth.permissions p WHERE p.id IN (
          SELECT up.permission_id FROM auth.user_permissions up WHERE up.user_id = u.id UNION SELECT rp.permission_id FROM auth.user_roles ur JOIN auth.role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id
        )
      ) AS permissions,
      COALESCE((SELECT id FROM client), (SELECT f.id FROM observatory.flows f WHERE f.id = ${clientFlowId}::uuid AND f.user_id = u.id AND f.origin = 'client')) AS client_flow_id
    FROM auth.users u WHERE u.id = ${session.user_id} AND u.is_active
  `;
  if (!user) return null;

  const { client_flow_id: clientFlow, ...rest } = user;
  return { ...rest, session_flow_id: session.flow_id, parent_flow_id: clientFlow ?? session.flow_id };
});

/** A 400/403 response when any role isn't below the user or any permission isn't held by them; `type` names the denied flow */
export const checkGrants = async (user, roleIds, permissionIds, type) => {
  const sql = neon(process.env.DATABASE_URL);
  const [roles, permissions] = await Promise.all([sql`SELECT priority FROM auth.roles WHERE id = ANY(${roleIds}::uuid[])`, sql`SELECT action_name FROM auth.permissions WHERE id = ANY(${permissionIds}::uuid[])`]);
  if (roles.length !== new Set(roleIds).size || permissions.length !== new Set(permissionIds).size) return Response.json({ error: 'One or more role or permission ids do not exist' }, { status: 400 });
  if (!roles.every((role) => outranks(user, role.priority))) return deny(user, { type, error: 'You can only assign roles below your own priority' });
  if (!permissions.every((permission) => hasPermission(user, permission.action_name))) return deny(user, { type, error: 'You can only grant permissions you hold yourself' });

  return null;
};
