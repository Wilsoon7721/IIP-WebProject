import { createInvitedUser } from '@/lib/auth';
import { decrypt } from '@/lib/crypto';
import { checkGrants, deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const withEmail = ({ email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...user }) => ({ ...user, email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${user.id}`) });

export const GET = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'users.read')) return deny(user, { permission: 'users.read' });

  const sql = neon(process.env.DATABASE_URL);
  const users = await sql`
    SELECT u.id, u.name, u.email_ciphertext, u.email_encrypted_dek, u.is_active, u.created_at,
      (
        SELECT json_build_object('id', r.id, 'name', r.name, 'priority', r.priority)
        FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id
        WHERE ur.user_id = u.id
        ORDER BY r.priority DESC, (SELECT count(*) FROM auth.role_permissions rp WHERE rp.role_id = r.id) DESC, r.name
        LIMIT 1
      ) AS primary_role,
      COALESCE((
        SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'priority', r.priority) ORDER BY r.priority DESC, r.name)
        FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id
      ), '[]') AS roles,
      COALESCE((
        SELECT json_agg(json_build_object('id', p.id, 'action_name', p.action_name) ORDER BY p.action_name)
        FROM auth.user_permissions up JOIN auth.permissions p ON p.id = up.permission_id WHERE up.user_id = u.id
      ), '[]') AS permissions
    FROM auth.users u
    ORDER BY u.created_at DESC
  `;
  return Response.json(users.map(withEmail));
};

/** Invites a user from an email and an optional role */
export const POST = async (request) => {
  const body = await request.json().catch(() => null);
  const { roleId = null } = body ?? {};
  if (roleId !== null && !UUID.test(roleId)) return Response.json({ error: 'roleId must be a UUID or null' }, { status: 400 });

  const user = await getUser();
  if (!hasPermission(user, 'users.create')) return deny(user, { type: 'users.invite', permission: 'users.create' });

  const roleIds = roleId ? [roleId] : [];
  const refusal = await checkGrants(user, roleIds, [], 'users.invite');
  if (refusal) return refusal;

  try {
    const { user: invited, inviteUrl, expiresAt } = await createInvitedUser({
      email: body?.email,
      name: typeof body?.email === 'string' ? body.email.trim().split('@')[0] : null,
      roleIds,
      invitedBy: user.id,
      parentFlowId: user.parent_flow_id,
      baseUrl: process.env.APP_URL || new URL(request.url).origin
    });
    return Response.json({ ...invited, invite_url: inviteUrl, invite_expires_at: expiresAt }, { status: 201 });
  } catch (error) {
    if (error.status) return Response.json({ error: error.message }, { status: error.status });

    throw error;
  }
};
