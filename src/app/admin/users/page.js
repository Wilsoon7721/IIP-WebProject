import DataTable, { Badge, BadgeList, DataTableSkeleton } from '@/components/DataTable';
import { decrypt } from '@/lib/crypto';
import { getUser, hasPermission } from '@/lib/permissions';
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
        <span className='block font-medium text-neutral-900'>{user.name}</span>
        <span className='block text-xs text-neutral-500'>{user.email}</span>
      </span>
    )
  },
  { label: 'Roles', render: (user) => <BadgeList items={user.roles} empty='No roles' highlightFirst /> },
  { label: 'Direct grants', className: 'sm:text-right', render: (user) => user.direct_permissions },
  { label: 'Status', render: (user) => <Badge tone={user.is_active ? 'brand' : 'danger'}>{user.is_active ? 'Active' : 'Disabled'}</Badge> },
  { label: 'Created', className: 'whitespace-nowrap', render: (user) => dateFormat.format(user.created_at) }
];

const UsersList = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'users.read')) return <DataTable columns={[]} rows={[]} empty={user ? 'You do not have permission to view users.' : 'Sign in to view users.'} />;

  const sql = neon(process.env.DATABASE_URL);
  const [users] = await Promise.all([
    sql`
      SELECT u.id, u.name, u.email_ciphertext, u.email_encrypted_dek, u.is_active, u.created_at,
        COALESCE(array_agg(r.name ORDER BY r.priority DESC, (SELECT count(*) FROM auth.role_permissions rp WHERE rp.role_id = r.id) DESC, r.name) FILTER (WHERE r.id IS NOT NULL), '{}') AS roles,
        (SELECT count(*)::int FROM auth.user_permissions up WHERE up.user_id = u.id) AS direct_permissions
      FROM auth.users u
      LEFT JOIN auth.user_roles ur ON ur.user_id = u.id
      LEFT JOIN auth.roles r ON r.id = ur.role_id
      GROUP BY u.id
      ORDER BY u.created_at DESC
    `
  ]);

  const rows = users.map(({ email_ciphertext: ciphertext, email_encrypted_dek: encryptedDek, ...row }) => ({
    ...row,
    email: decrypt({ ciphertext, encryptedDek }, `auth.users.email:${row.id}`)
  }));

  return <DataTable columns={columns} rows={rows} rowKey={(row) => row.id} empty='No users yet.' />;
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
