// Registered by src\instrumentation.js
export const PERMISSIONS = {
  'users.read': 'View users and their access',
  'users.create': 'Invite new users',
  'users.edit.name': "Change a user's name",
  'users.edit.status': 'Activate or deactivate users',
  'users.edit.permissions': "Change a user's roles and direct permissions",
  'users.edit.*': 'Every users.edit permission',
  'users.delete': 'Delete users',
  'roles.read': 'View roles and the permissions they grant',
  'roles.create': 'Create roles below your own priority',
  'roles.edit.name': 'Rename roles',
  'roles.edit.description': "Change a role's description",
  'roles.edit.priority': "Change a role's priority",
  'roles.edit.permissions': 'Change the permissions a role grants',
  'roles.edit.*': 'Every roles.edit permission',
  'roles.delete': 'Delete roles below your own priority',
  'permissions.read': 'View registered permissions',
  'permissions.write': 'Register, edit and delete permissions',
  'observatory.audit_logs': 'View audit logs and the flows they belong to',
  'observatory.clickstream': 'View the page views and clicks recorded inside flows',
  'reports.read': 'View exception reports and their orders',
  'reports.review': 'Upload order documents and run checks',
  'reports.approve': 'Accept exceptions and clear orders for the ERP',
  'claims.read': 'View expense claim runs, flags and receipts',
  'claims.review': 'Start expense claim runs and confirm values read from receipts',
  'claims.approve': 'Accept claim flags, close runs and edit GST rules',
  'delivery.read': 'View delivery documents and extraction results',
  'delivery.review': 'Upload, extract and review delivery documents'
};

/** `a.b.*` grants `a.b` and everything under it, and `*` grants every node. */
export const grants = (held, node) => held === node || held === '*' || (held.endsWith('.*') && (node === held.slice(0, -2) || node.startsWith(held.slice(0, -1))));
