import { reissueInvite } from '@/lib/auth';
import { deny, getUser, hasPermission, outranks } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POST = async (request, { params }) => {
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'User not found or already registered' }, { status: 404 });

  const sql = neon(process.env.DATABASE_URL);
  const [user, [target]] = await Promise.all([
    getUser(),
    sql`SELECT (SELECT max(r.priority) FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS priority FROM auth.users u WHERE u.id = ${id}`
  ]);
  if (!hasPermission(user, 'users.create')) return deny(user, { type: 'users.invite', permission: 'users.create', resource: { table: 'auth.users', id } });
  if (target && !outranks(user, target.priority)) return deny(user, { type: 'users.invite', resource: { table: 'auth.users', id }, error: 'You can only re-invite users below your own priority' });

  try {
    const result = await reissueInvite({ userId: id, invitedBy: user.id, parentFlowId: user.parent_flow_id, baseUrl: process.env.APP_URL || new URL(request.url).origin });
    return Response.json({ invite_url: result.inviteUrl, invite_expires_at: result.expiresAt, ...result }, { status: 201 });
  } catch (error) {
    if (error.status) return Response.json({ error: error.message }, { status: error.status });

    throw error;
  }
};
