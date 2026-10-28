import { createInvitedUser } from '@/lib/auth';
import { checkGrants, deny, getUser, hasPermission } from '@/lib/permissions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Creates a pending user and returns their invite link */
export const POST = async (request) => {
  const body = await request.json().catch(() => null);
  const { roleIds = [], permissionIds = [] } = body ?? {};
  for (const ids of [roleIds, permissionIds]) {
    if (!Array.isArray(ids) || !ids.every((id) => UUID.test(id))) return Response.json({ error: 'roleIds and permissionIds must be arrays of UUIDs' }, { status: 400 });
  }

  const user = await getUser();
  if (!hasPermission(user, 'users.create')) return deny(user, { type: 'users.invite', permission: 'users.create' });
  if (permissionIds.length && !hasPermission(user, 'users.edit.permissions')) return deny(user, { type: 'users.invite', permission: 'users.edit.permissions' });

  const refusal = await checkGrants(user, roleIds, permissionIds, 'users.invite');
  if (refusal) return refusal;

  try {
    const result = await createInvitedUser({
      email: body?.email,
      name: body?.name,
      isActive: body?.isActive,
      roleIds,
      permissionIds,
      invitedBy: user.id,
      parentFlowId: user.parent_flow_id,
      baseUrl: process.env.APP_URL || new URL(request.url).origin
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    if (error.status) return Response.json({ error: error.message }, { status: error.status });

    throw error;
  }
};
