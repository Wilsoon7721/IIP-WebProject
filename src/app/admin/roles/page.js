import RoleActions, { CreateRoleButton } from '@/app/admin/roles/RoleActions';
import DataTable, { BadgeList, DataTableSkeleton } from '@/components/DataTable';
import { getUser, hasPermission, isAdministrator, outranks } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'All Roles' };

const columns = [
  { label: 'Role', render: (role) => <span className='font-medium text-neutral-900'>{role.name}</span> },
  { label: 'Priority', className: 'sm:text-right', render: (role) => role.priority },
  { label: 'Description', render: (role) => role.description || <span className='text-neutral-400'>—</span> },
  { label: 'Permissions', render: (role) => <BadgeList items={role.permissions} empty='None' /> },
  { label: 'Users', className: 'sm:text-right', render: (role) => role.user_count }
];

const RolesList = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'roles.read')) return <DataTable columns={[]} rows={[]} empty={user ? 'You do not have permission to view roles.' : 'Sign in to view roles.'} />;

  const sql = neon(process.env.DATABASE_URL);
  const [roles, permissions] = await Promise.all([
    sql`
      SELECT r.id, r.name, r.description, r.priority, COALESCE(array_agg(p.action_name ORDER BY p.action_name) FILTER (WHERE p.id IS NOT NULL), '{}') AS permissions,
        COALESCE(array_agg(p.id) FILTER (WHERE p.id IS NOT NULL), '{}') AS permission_ids, (SELECT count(*)::int FROM auth.user_roles ur WHERE ur.role_id = r.id) AS user_count
      FROM auth.roles r LEFT JOIN auth.role_permissions rp ON rp.role_id = r.id LEFT JOIN auth.permissions p ON p.id = rp.permission_id GROUP BY r.id ORDER BY r.priority DESC, r.name
    `,
    sql`SELECT id, action_name, description FROM auth.permissions ORDER BY action_name`
  ]);

  const maxPriority = user.priority === null ? null : user.priority - (isAdministrator(user) ? 0 : 1);
  const grantablePermissions = permissions.map((permission) => ({ ...permission, grantable: hasPermission(user, permission.action_name) }));
  const actionsColumn = {
    label: 'Actions',
    className: 'sm:text-right',
    render: (role) => {
      const manageable = outranks(user, role.priority);
      const others = roles.filter((other) => other.id !== role.id);
      const soleTop = role.priority === user.top_priority && !others.some((other) => other.priority === role.priority);
      const nextPriority = others.length ? Math.max(...others.map((other) => other.priority)) : null;
      return (
        <RoleActions
          role={role}
          can={{
            name: hasPermission(user, 'roles.edit.name') && manageable,
            description: hasPermission(user, 'roles.edit.description') && manageable,
            priority: hasPermission(user, 'roles.edit.priority') && manageable,
            permissions: hasPermission(user, 'roles.edit.permissions') && manageable,
            delete: hasPermission(user, 'roles.delete') && manageable
          }}
          locks={{ delete: soleTop && 'Only top-priority role, so delete is locked.', minPriority: soleTop ? nextPriority : null }}
          maxPriority={maxPriority}
          permissions={grantablePermissions} />
      );
    }
  };

  return (
    <>
      {hasPermission(user, 'roles.create') && maxPriority !== null && (
        <div className='mb-4 flex justify-end'>
          <CreateRoleButton maxPriority={maxPriority} permissions={grantablePermissions} />
        </div>
      )}
      <DataTable columns={[...columns, actionsColumn]} rows={roles} rowKey={(role) => role.id} empty='No roles yet.' />
    </>
  );
};

const RolesPage = () => {
  return (
    <>
      <header className='mb-6'>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>All Roles</h1>
      </header>
      <Suspense fallback={<DataTableSkeleton />}>
        <RolesList />
      </Suspense>
    </>
  );
};

export default RolesPage;
