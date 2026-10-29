'use client';

import Dialog, { Button, ConfirmDialog, DialogActions, DialogColumn, Field, INPUT, PermissionPicker, useSubmit } from '@/components/Dialog';
import { grants } from '@/lib/permission-nodes';
import { ChevronDown, Pencil, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';

export const InviteUserButton = ({ roles }) => {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [invite, setInvite] = useState(null);
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(setInvite);

  return (
    <>
      <Button
        onClick={() => {
          setEmail('');
          setRoleId('');
          setInvite(null);
          reset();
          setOpen(true);
        }}>
        <UserPlus className='size-4' />
        Invite user
      </Button>
      <Dialog open={open} onClose={close} title='Invite user' flow='users.invite'>
        {invite
          ? (
            <>
              <div data-private className='space-y-3 px-5 py-4 text-sm text-neutral-600'>
                <p>
                  <span className='font-medium text-neutral-900'>{invite.email}</span> has been invited. Email isn't set up yet, so share this registration link with them. It expires{' '}
                  {new Date(invite.invite_expires_at).toLocaleString('en-SG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' })}.
                </p>
                <input readOnly value={invite.invite_url} onFocus={(event) => event.target.select()} className={`${INPUT} font-mono text-xs`} />
              </div>
              <DialogActions>
                <Button data-track='users.invite.copy-link' onClick={() => navigator.clipboard.writeText(invite.invite_url).catch(() => {})}>Copy link</Button>
                <Button tone='secondary' onClick={close}>
                  Done
                </Button>
              </DialogActions>
            </>
          )
          : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submit('/api/users', 'POST', { email, roleId: roleId || null });
              }}>
              <div className='space-y-4 px-5 py-4'>
                <Field label='Email'>
                  <input type='email' required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} className={INPUT} />
                </Field>
                <Field label='Role' hint='Only roles below your own priority can be assigned.'>
                  <select value={roleId} onChange={(event) => setRoleId(event.target.value)} className={INPUT}>
                    <option value=''>No role</option>
                    {roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <DialogActions status={status} error={error}>
                <Button tone='secondary' onClick={close}>
                  Cancel
                </Button>
                <Button type='submit' disabled={pending}>
                  Create invite
                </Button>
              </DialogActions>
            </form>
          )}
      </Dialog>
    </>
  );
};

/** Edit and delete buttons for one user. `can` says what the viewer may change and `locks` what safeguards block. */
const UserActions = ({ user, can, locks, roles, permissions }) => {
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState(null);
  const [roleQuery, setRoleQuery] = useState('');
  const [rolePage, setRolePage] = useState(0);
  const [expandedRole, setExpandedRole] = useState(null);
  const close = () => setDialog(null);
  const { submit, status, pending, error, reset } = useSubmit(close);
  const update = (changes) => setForm((current) => ({ ...current, ...changes }));
  const canEdit = can.name || can.status || can.access;

  if (!canEdit && !can.delete) return null;

  const sameIds = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
  const changes = form && {
    ...(can.name && form.name !== (user.name ?? '') && { name: form.name }),
    ...(can.status && form.isActive !== user.is_active && { isActive: form.isActive }),
    ...(can.access && !sameIds(form.roleIds, user.role_ids) && { roleIds: form.roleIds }),
    ...(can.access && !sameIds(form.permissionIds, user.permission_ids) && { permissionIds: form.permissionIds })
  };

  const selectedRoles = form ? roles.filter((role) => form.roleIds.includes(role.id)) : [];
  const inheritedFrom = (permission) =>
    selectedRoles
      .filter((role) => role.permissions.some((held) => grants(held, permission.action_name)))
      .map((role) => role.name)
      .join(', ') || null;
  const inherited = permissions.map((permission) => ({ permission, source: inheritedFrom(permission) })).filter(({ source }) => source);
  const search = roleQuery.trim().toLowerCase();
  const matchingRoles = roles.filter((role) => !search || role.name.toLowerCase().includes(search) || role.description?.toLowerCase().includes(search));
  const page = Math.min(rolePage, Math.max(0, Math.ceil(matchingRoles.length / 10) - 1));
  const confirmDelete = () => {
    reset();
    setDialog('delete');
  };

  return (
    <span className='inline-flex gap-1'>
      {canEdit && (
        <Button
          tone='ghost'
          data-track='users.edit'
          aria-label={`Edit ${user.name ?? user.email}`}
          className='px-2 py-1.5'
          onClick={() => {
            setForm({ name: user.name ?? '', isActive: user.is_active, roleIds: user.role_ids, permissionIds: user.permission_ids });
            setRoleQuery('');
            setRolePage(0);
            setExpandedRole(null);
            reset();
            setDialog('edit');
          }}>
          <Pencil className='size-4' />
        </Button>
      )}
      {can.delete && (
        <Button tone='ghost' data-track='users.delete' aria-label={`Delete ${user.name ?? user.email}`} title={locks.delete || undefined} disabled={Boolean(locks.delete)} className='px-2 py-1.5 hover:text-red-600' onClick={confirmDelete}>
          <Trash2 className='size-4' />
        </Button>
      )}

      <Dialog wide open={dialog === 'edit'} onClose={close} title={`Edit ${user.name ?? user.email}`} flow='users.edit'>
        {form && (
          <form
            className='flex min-h-0 flex-1 flex-col'
            onSubmit={(event) => {
              event.preventDefault();
              submit(`/api/users/${user.id}`, 'PATCH', changes, { closeAfter: 1000 });
            }}>
            <div className='min-h-0 flex-1 divide-y divide-neutral-200 overflow-y-auto text-left lg:grid lg:grid-cols-[19rem_minmax(0,1fr)_minmax(0,1.2fr)] lg:grid-rows-[minmax(0,1fr)] lg:divide-x lg:divide-y-0 lg:overflow-hidden'>
              <DialogColumn
                notices={[
                  !can.name && !can.status ? "You cannot change this user's name and status." : !can.name ? "You cannot change this user's name." : !can.status && "You cannot change this user's status.",
                  can.status && locks.status,
                  can.delete && locks.delete
                ]}>
                <h3 className='text-xs font-semibold uppercase tracking-wider text-neutral-500'>Profile</h3>
                <Field label='Name'>
                  <input required maxLength={255} disabled={!can.name} value={form.name} onChange={(event) => update({ name: event.target.value })} className={INPUT} />
                </Field>
                <Field label='Email' hint='Email addresses cannot be changed.'>
                  <input type='email' readOnly disabled value={user.email} className={INPUT} />
                </Field>
                <label
                  title={locks.status || undefined}
                  className={`flex min-h-11 items-center gap-3 rounded-lg border border-neutral-200 px-3 text-sm ${can.status && !locks.status ? 'cursor-pointer text-neutral-800' : 'cursor-not-allowed text-neutral-400'}`}>
                  <input type='checkbox' disabled={!can.status || Boolean(locks.status)} checked={form.isActive} onChange={(event) => update({ isActive: event.target.checked })} className='size-4 accent-brand-600' />
                  Account is active
                </label>
                {can.delete && (
                  <div className='border-t border-neutral-200 pt-5'>
                    <Button tone='secondary' title={locks.delete || undefined} disabled={Boolean(locks.delete)} onClick={confirmDelete} className='w-full text-red-600 hover:bg-red-50'>
                      <Trash2 className='size-4' />
                      Delete user
                    </Button>
                  </div>
                )}
              </DialogColumn>

              <DialogColumn notices={[!can.access ? "You cannot change this user's roles." : typeof locks.topRole === 'number' && 'Last Administrator, so the role is locked.']}>
                <div className='flex items-baseline justify-between gap-3'>
                  <h3 className='text-xs font-semibold uppercase tracking-wider text-neutral-500'>Roles</h3>
                  <span className='text-xs text-neutral-500'>{form.roleIds.length} selected</span>
                </div>
                {can.access && <p className='text-xs text-neutral-500'>Roles above your own priority are locked.</p>}
                <input
                  type='search'
                  value={roleQuery}
                  onChange={(event) => {
                    setRoleQuery(event.target.value);
                    setRolePage(0);
                  }}
                  placeholder='Search roles'
                  aria-label='Search roles'
                  className={INPUT} />
                {matchingRoles.length === 0 && <p className='py-4 text-center text-sm text-neutral-400'>{roles.length ? 'No roles match your search.' : 'No roles exist yet.'}</p>}
                <ul className='divide-y divide-neutral-100 rounded-lg border border-neutral-200 empty:hidden'>
                  {matchingRoles.slice(page * 10, page * 10 + 10).map((role) => {
                    const locked = !can.access || !role.assignable || (locks.topRole === role.priority && form.roleIds.includes(role.id));
                    const expanded = expandedRole === role.id;
                    return (
                      <li key={role.id}>
                        <div className='flex items-start gap-3 px-3 py-2.5'>
                          <input
                            type='checkbox'
                            id={`role-${user.id}-${role.id}`}
                            checked={form.roleIds.includes(role.id)}
                            disabled={locked}
                            onChange={(event) => update({ roleIds: event.target.checked ? [...form.roleIds, role.id] : form.roleIds.filter((id) => id !== role.id) })}
                            className='mt-1 size-4 shrink-0 accent-brand-600' />
                          <label htmlFor={`role-${user.id}-${role.id}`} className={`min-w-0 flex-1 text-sm ${locked ? 'cursor-not-allowed text-neutral-400' : 'cursor-pointer text-neutral-900'}`}>
                            <span className='flex flex-wrap items-baseline gap-x-2'>
                              <span className='font-medium'>{role.name}</span>
                              <span className='text-xs text-neutral-500'>Priority {role.priority}</span>
                            </span>
                            {role.description && <span className='block text-xs text-neutral-500'>{role.description}</span>}
                          </label>
                          <button
                            type='button'
                            onClick={() => setExpandedRole(expanded ? null : role.id)}
                            aria-expanded={expanded}
                            className='flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-neutral-600 hover:bg-neutral-100'>
                            {role.permissions.length} {role.permissions.length === 1 ? 'permission' : 'permissions'}
                            <ChevronDown className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                          </button>
                        </div>
                        {expanded && (
                          <div className='flex flex-wrap gap-1 bg-neutral-50 px-3 py-2.5'>
                            {role.permissions.length
                              ? (
                                role.permissions.map((node) => (
                                  <code key={node} className='rounded bg-white px-1.5 py-0.5 font-mono text-xs text-neutral-700 ring-1 ring-neutral-200'>
                                    {node}
                                  </code>
                                ))
                              )
                              : <span className='text-xs text-neutral-400'>This role grants no permissions.</span>}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {matchingRoles.length > 10 && (
                  <div className='flex items-center justify-between text-xs text-neutral-500'>
                    <span>
                      {page * 10 + 1}–{Math.min(matchingRoles.length, page * 10 + 10)} of {matchingRoles.length}
                    </span>
                    <span className='flex gap-1'>
                      <Button tone='ghost' className='px-2.5 py-1.5' disabled={page === 0} onClick={() => setRolePage(page - 1)}>
                        Previous
                      </Button>
                      <Button tone='ghost' className='px-2.5 py-1.5' disabled={(page + 1) * 10 >= matchingRoles.length} onClick={() => setRolePage(page + 1)}>
                        Next
                      </Button>
                    </span>
                  </div>
                )}
              </DialogColumn>

              <DialogColumn notices={[!can.access && "You cannot change this user's permissions."]}>
                <details className='rounded-lg border border-neutral-200'>
                  <summary className='flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-semibold text-neutral-800 hover:bg-neutral-50'>
                    Inherited permissions
                    <span className='text-xs font-medium text-neutral-500'>
                      {inherited.length} from {selectedRoles.length} {selectedRoles.length === 1 ? 'role' : 'roles'}
                    </span>
                  </summary>
                  <ul className='divide-y divide-neutral-100 border-t border-neutral-200'>
                    {inherited.length === 0 && <li className='px-3 py-3 text-sm text-neutral-400'>The selected roles grant no permissions.</li>}
                    {inherited.map(({ permission, source }) => (
                      <li key={permission.id} className='flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm'>
                        <code className='break-all font-mono text-[13px] text-neutral-800'>{permission.action_name}</code>
                        <span className='text-xs text-neutral-500'>from {source}</span>
                      </li>
                    ))}
                  </ul>
                </details>
                <div>
                  <h3 className='text-xs font-semibold uppercase tracking-wider text-neutral-500'>Direct permissions</h3>
                  {can.access && <p className='mt-1 text-xs text-neutral-500'>Granted on top of their roles. You can only grant permissions you hold yourself.</p>}
                </div>
                <PermissionPicker
                  permissions={permissions}
                  selected={form.permissionIds}
                  onChange={(permissionIds) => update({ permissionIds })}
                  isLocked={(permission) => !can.access || (!permission.grantable && !user.permission_ids.includes(permission.id))}
                  alsoFrom={inheritedFrom} />
              </DialogColumn>
            </div>
            <DialogActions status={status} error={error}>
              <Button tone='secondary' onClick={close}>
                Cancel
              </Button>
              <Button type='submit' disabled={pending || Object.keys(changes).length === 0}>
                Save changes
              </Button>
            </DialogActions>
          </form>
        )}
      </Dialog>

      <ConfirmDialog open={dialog === 'delete'} onClose={close} title='Delete user' flow='users.delete' confirmLabel='Delete user' onConfirm={() => submit(`/api/users/${user.id}`, 'DELETE')} pending={pending} status={status} error={error}>
        <span className='font-medium text-neutral-900'>{user.name ?? user.email}</span> ({user.email}) will lose access immediately. This cannot be undone.
      </ConfirmDialog>
    </span>
  );
};

export default UserActions;
