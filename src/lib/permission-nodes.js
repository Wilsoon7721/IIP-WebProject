// Registered by src\instrumentation.js
export const PERMISSIONS = {
  'users.read': 'View users and their access',
  'users.create': 'Invite new users',
  'users.edit.name': "Change a user's name",
  'users.edit.email': "Change a user's email address",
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
  'permissions.read': 'View registered permissions'
};
