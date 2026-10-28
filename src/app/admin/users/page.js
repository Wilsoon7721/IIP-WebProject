import UserActions, { InviteUserButton } from '@/app/admin/users/UserActions';
import DataTable, { Badge, BadgeList, DataTableSkeleton } from '@/components/DataTable';
import { decrypt } from '@/lib/crypto';
import { getUser, hasPermission, outranks } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'All Users' };

const dateFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeZone: 'Asia/Singapore' });

const columns = [
  {
    label: 'User',
    render: (user) => (
      <span className='block'>
        <span className='block font-medium text-neutral-900'>{user.name ?? '—'}</span>
        <span className='block text-xs text-neutral-500'>{user.email}</span>
      </span>
    )
  },
  { label: 'Roles', render: (user) => <BadgeList items={user.roles} empty='No roles' highlightFirst /> },
  { label: 'Direct grants', className: 'sm:text-right', render: (user) => user.permission_ids.length },
  {
    label: 'Status',
    render: (user) => {
      if (!user.is_active) return <Badge tone='danger'>Disabled</Badge>;

      return user.invited ? <Badge>Invited</Badge> : <Badge tone='brand'>Active</Badge>;
    }
  },
  { label: 'Created', className: 'whitespace-nowrap', render: (user) => dateFormat.format(user.created_at) }
];

const UsersList = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'users.read')) return <DataTable columns={[]} rows={[]} empty={user ? 'You do not have permission to view users.' : 'Sign in to view users.'} />;

  const sql = neon(process.env.DATABASE_URL);
  const [users, roles, permissions] = await Promise.all([
    sql`
      SELECT u.id, u.name, u.email_ciphertext, u.email_encrypted_dek, u.is_active, u.password_hash IS NULL AS invited, u.created_at, max(r.priority) AS priority,
        COALESCE(array_agg(r.name ORDER BY r.priority DESC, (SELECT count(*) FROM auth.role_permissions rp WHERE rp.role_id = r.id) DESC, r.name) FILTER (WHERE r.id IS NOT NULL), '{}') AS roles,
        COALESCE(array_agg(r.id) FILTER (WHERE r.id IS NOT NULL), '{}') AS role_ids,
        ARRAY(SELECT up.permission_id FROM auth.user_permissions up WHERE up.user_id = u.id) AS permission_ids
      FROM auth.users u
      LEFT JOIN auth.user_roles ur ON ur.user_id = u.id
      LEFT JOIN auth.roles r ON r.id = ur.role_id
      GROUP BY u.id
      ORDER BY u.created_at DESC
    `,
    sql`
      SELECT r.id, r.name, r.description, r.priority, ARRAY(SELECT p.action_name FROM auth.role_permissions rp JOIN auth.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id ORDER BY p.action_name) AS permissions
      FROM auth.roles r
      ORDER BY r.priority DESC, r.name
    `,
    sql`SELECT id, action_name, description FROM auth.permissions ORDER BY action_name`
  ]);

  const assignableRoles = roles.map((role) => ({ ...role, assignable: outranks(user, role.priority) }));
  const grantablePermissions = permissions.map((permission) => ({ ...permission, grantable: hasPermission(user, permission.action_name) }));
  const rows = users.map(({ email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...row }) => ({
    ...row,
    email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${row.id}`)
  }));
  const administrators = rows.filter((row) => row.priority !== null && row.priority === user.top_priority);
  const activeAdministrators = administrators.filter((row) => row.is_active).length;
  const actionsColumn = {
    label: 'Actions',
    className: 'sm:text-right',
    render: (row) => {
      const isSelf = row.id === user.id;
      const manageable = !isSelf && outranks(user, row.priority);
      const isAdministrator = administrators.includes(row);
      return (
        <UserActions
          user={row}
          can={{
            name: hasPermission(user, 'users.edit.name') && (isSelf || manageable),
            status: hasPermission(user, 'users.edit.status') && manageable,
            access: hasPermission(user, 'users.edit.permissions') && manageable,
            delete: hasPermission(user, 'users.delete') && manageable
          }}
          locks={{
            delete: isAdministrator && administrators.length <= 1 && 'Last Administrator, so delete is locked.',
            status: isAdministrator && row.is_active && activeAdministrators <= 1 && 'Last active Administrator, so status is locked.',
            topRole: isAdministrator && administrators.length <= 1 && user.top_priority
          }}
          roles={assignableRoles}
          permissions={grantablePermissions} />
      );
    }
  };

  return (
    <>
      {hasPermission(user, 'users.create') && (
        <div className='mb-4 flex justify-end'>
          <InviteUserButton roles={assignableRoles.filter((role) => role.assignable)} />
        </div>
      )}
      <DataTable columns={[...columns, actionsColumn]} rows={rows} rowKey={(row) => row.id} empty='No users yet.' />
    </>
  );
};

const UsersPage = () => {
  return (
    <>
      <header className='mb-6'>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>All Users</h1>
      </header>
      <Suspense fallback={<DataTableSkeleton />}>
        <UsersList />
      </Suspense>
    </>
  );
};

export default UsersPage;
