import { neon } from '@neondatabase/serverless';

const registered = new Map();

/** Upserts a permission node once per server instance, so any section can declare the nodes it guards. */
export function registerPermission(node, description) {
  if (!registered.has(node)) {
    const sql = neon(process.env.DATABASE_URL);
    const pending = sql`
      INSERT INTO auth.permissions (action_name, description)
      VALUES (${node}, ${description})
      ON CONFLICT (action_name) DO UPDATE SET description = EXCLUDED.description
      WHERE auth.permissions.description IS DISTINCT FROM EXCLUDED.description
    `.then(() => node);
    pending.catch(() => registered.delete(node));
    registered.set(node, pending);
  }

  return registered.get(node);
}

export function registerPermissions(entries) {
  return Promise.all(Object.entries(entries).map(([node, description]) => registerPermission(node, description)));
}

/** True when an active user holds the node through an assigned role or a direct grant. */
export async function hasPermission(userId, node) {
  const sql = neon(process.env.DATABASE_URL);
  const [row] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM auth.users u
      JOIN auth.permissions p ON p.action_name = ${node}
      WHERE u.id = ${userId} AND u.is_active AND (
        EXISTS (SELECT 1 FROM auth.user_permissions up WHERE up.user_id = u.id AND up.permission_id = p.id)
        OR EXISTS (
          SELECT 1 FROM auth.user_roles ur
          JOIN auth.role_permissions rp ON rp.role_id = ur.role_id
          WHERE ur.user_id = u.id AND rp.permission_id = p.id
        )
      )
    ) AS allowed
  `;
  return row.allowed;
}
