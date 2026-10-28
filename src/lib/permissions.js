import { findSessionUserId, SESSION_COOKIE } from '@/lib/auth';
import { grants } from '@/lib/permission-nodes';
import { neon } from '@neondatabase/serverless';
import { cookies } from 'next/headers';

export const hasPermission = (user, node) => Boolean(user?.permissions.some((held) => grants(held, node)));

/** True when the user holds the top-priority role in auth.roles. */
export const isAdministrator = (user) => user?.priority != null && user.priority === user.top_priority;

/** Checks if the user's highest role outranks a given priority; Administrators also manage their own rank. */
export const outranks = (user, priority) => (user?.priority ?? -Infinity) > (priority ?? -Infinity) || (isAdministrator(user) && priority === user.priority);

export const deny = (user) =>
  Response.json(
    {
      error: user
        ? 'You do not have permission to do that.'
        : 'Please sign in to continue.'
    },
    { status: user ? 403 : 401 }
  );

/** The signed-in active user with their highest role priority and every permission they have */
export const getUser = async () => {
  const userId = await findSessionUserId((await cookies()).get(SESSION_COOKIE)?.value);
  if (!userId) return null;

  const sql = neon(process.env.DATABASE_URL);
  const [user] =
    await sql`SELECT u.id, (SELECT max(r.priority) FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS priority, (SELECT max(priority) FROM auth.roles) AS top_priority, ARRAY( SELECT p.action_name FROM auth.permissions p WHERE p.id IN ( SELECT up.permission_id FROM auth.user_permissions up WHERE up.user_id = u.id UNION SELECT rp.permission_id FROM auth.user_roles ur JOIN auth.role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id ) ) AS permissions FROM auth.users u WHERE u.id = ${userId} AND u.is_active`;

  return user ?? null;
};

/** A 400/403 response when any role isn't below the user or any permission isn't held by them */
export const checkGrants = async (user, roleIds, permissionIds) => {
  const sql = neon(process.env.DATABASE_URL);
  const [roles, permissions] = await Promise.all([
    sql`SELECT priority FROM auth.roles WHERE id = ANY(${roleIds}::uuid[])`,
    sql`SELECT action_name FROM auth.permissions WHERE id = ANY(${permissionIds}::uuid[])`
  ]);
  if (roles.length !== new Set(roleIds).size || permissions.length !== new Set(permissionIds).size)
    return Response.json(
      { error: 'One or more role or permission ids do not exist' },
      { status: 400 }
    );
  if (!roles.every((role) => outranks(user, role.priority)))
    return Response.json(
      { error: 'You can only assign roles below your own priority' },
      { status: 403 }
    );
  if (!permissions.every((permission) => hasPermission(user, permission.action_name)))
    return Response.json(
      { error: 'You can only grant permissions you hold yourself' },
      { status: 403 }
    );

  return null;
};
