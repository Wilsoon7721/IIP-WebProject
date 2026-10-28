import DataTable, { BadgeList, DataTableSkeleton } from '@/components/DataTable';
import { getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { connection } from 'next/server';
import { Suspense } from 'react';

export const metadata = { title: 'All Permissions' };

const columns = [
  {
    label: 'Node',
    render: (permission) => (
      <code className='rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-xs text-neutral-800'>
        {permission.action_name}
      </code>
    )
  },
  {
    label: 'Description',
    render: (permission) => permission.description || <span className='text-neutral-400'>—</span>
  },
  {
    label: 'Granted by roles',
    render: (permission) => <BadgeList items={permission.roles} empty='None' />
  },
  {
    label: 'Direct grants',
    className: 'sm:text-right',
    render: (permission) => permission.direct_grants
  }
];

const PermissionsList = async () => {
  await connection();
  const user = await getUser();
  if (!hasPermission(user, 'permissions.read')) return <DataTable columns={[]} rows={[]} empty={user ? 'You do not have permission to view permissions.' : 'Sign in to view permissions.'} />;

  const sql = neon(process.env.DATABASE_URL);
  const permissions = await sql`
    SELECT p.id, p.action_name, p.description,
      COALESCE(array_agg(r.name ORDER BY r.priority DESC, r.name) FILTER (WHERE r.id IS NOT NULL), '{}') AS roles,
      (SELECT count(*)::int FROM auth.user_permissions up WHERE up.permission_id = p.id) AS direct_grants
    FROM auth.permissions p LEFT JOIN auth.role_permissions rp ON rp.permission_id = p.id LEFT JOIN auth.roles r ON r.id = rp.role_id GROUP BY p.id ORDER BY p.action_name
  `;

  return <DataTable columns={columns} rows={permissions} rowKey={(permission) => permission.id} empty='No permissions have been registered yet.' />;
};

const PermissionsPage = () => {
  return (
    <>
      <header className='mb-6'>
        <h1 className='mt-1 text-2xl font-semibold tracking-tight text-neutral-900 sm:text-3xl'>
          All Permissions
        </h1>
      </header>
      <Suspense fallback={<DataTableSkeleton />}>
        <PermissionsList />
      </Suspense>
    </>
  );
};

export default PermissionsPage;
