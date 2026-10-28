'use client';

import Dialog, { Button, Checklist, ConfirmDialog, DialogActions, Field, INPUT, useSubmit } from '@/components/Dialog';
import { Pencil, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';

export const InviteUserButton = ({ roles }) => {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [invite, setInvite] = useState(null);
  const close = () => setOpen(false);
  const { submit, pending, error, reset } = useSubmit(setInvite);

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
      <Dialog open={open} onClose={close} title='Invite user'>
        {invite
          ? (
            <>
              <div className='space-y-3 px-5 py-4 text-sm text-neutral-600'>
                <p>
                  <span className='font-medium text-neutral-900'>{invite.email}</span> has been invited. Email isn't set up yet, so share this registration link with them. It expires{' '}
                  {new Date(invite.invite_expires_at).toLocaleString('en-SG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' })}.
                </p>
                <input readOnly value={invite.invite_url} onFocus={(event) => event.target.select()} className={`${INPUT} font-mono text-xs`} />
              </div>
              <DialogActions>
                <Button onClick={() => navigator.clipboard.writeText(invite.invite_url).catch(() => {})}>Copy link</Button>
                <Button tone='secondary' onClick={close}>Done</Button>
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
                    {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                  </select>
                </Field>
              </div>
              <DialogActions error={error}>
                <Button tone='secondary' onClick={close}>Cancel</Button>
                <Button type='submit' disabled={pending}>{pending ? 'Inviting…' : 'Create invite'}</Button>
              </DialogActions>
            </form>
          )}
      </Dialog>
    </>
  );
};

/** Edit and delete buttons for one user; `can` says which parts the signed-in user may change. */
const UserActions = ({ user, can, roles, permissions }) => {
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState(null);
  const [reissued, setReissued] = useState(null);
  const close = () => setDialog(null);
  const { submit, pending, error, reset } = useSubmit((data) => (data?.invite_url ? setReissued(data) : close()));
  const update = (changes) => setForm((current) => ({ ...current, ...changes }));
  const canEdit = can.name || can.email || can.status || can.access;
  const changed = (field, original) => form[field] !== original;

  if (!canEdit && !can.delete) return null;

  return (
    <span className='inline-flex gap-1'>
      {canEdit && (
        <Button
          tone='ghost'
          aria-label={`Edit ${user.name ?? user.email}`}
          className='px-2 py-1.5'
          onClick={() => {
            setForm({ name: user.name ?? '', email: user.email, isActive: user.is_active, roleIds: user.role_ids, permissionIds: user.permission_ids });
            setReissued(null);
            reset();
            setDialog('edit');
          }}>
          <Pencil className='size-4' />
        </Button>
      )}
      {can.delete && (
        <Button
          tone='ghost'
          aria-label={`Delete ${user.name ?? user.email}`}
          className='px-2 py-1.5 hover:text-red-600'
          onClick={() => {
            reset();
            setDialog('delete');
          }}>
          <Trash2 className='size-4' />
        </Button>
      )}

      <Dialog open={dialog === 'edit'} onClose={close} title={`Edit ${user.name ?? user.email}`}>
        {reissued && (
          <>
            <p className='px-5 py-4 text-sm text-neutral-600'>
              Saved. The old invite link no longer works, so share this new one with <span className='font-medium text-neutral-900'>{reissued.email}</span>:
              <input readOnly value={reissued.invite_url} onFocus={(event) => event.target.select()} className={`${INPUT} mt-3 font-mono text-xs`} />
            </p>
            <DialogActions>
              <Button onClick={() => navigator.clipboard.writeText(reissued.invite_url).catch(() => {})}>Copy link</Button>
              <Button tone='secondary' onClick={close}>Done</Button>
            </DialogActions>
          </>
        )}
        {form && !reissued && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit(`/api/users/${user.id}`, 'PATCH', {
                ...(can.name && changed('name', user.name ?? '') && { name: form.name }),
                ...(can.email && changed('email', user.email) && { email: form.email }),
                ...(can.status && changed('isActive', user.is_active) && { isActive: form.isActive }),
                ...(can.access && { roleIds: form.roleIds, permissionIds: form.permissionIds })
              });
            }}>
            <div className='max-h-[60vh] space-y-4 overflow-y-auto px-5 py-4 text-left'>
              <Field label='Name'>
                <input required maxLength={255} disabled={!can.name} value={form.name} onChange={(event) => update({ name: event.target.value })} className={INPUT} />
              </Field>
              <Field label='Email' hint={user.invited ? 'Changing this replaces their pending invite link.' : undefined}>
                <input type='email' required disabled={!can.email} value={form.email} onChange={(event) => update({ email: event.target.value })} className={INPUT} />
              </Field>
              <label className={`flex items-center gap-3 text-sm ${can.status ? 'cursor-pointer text-neutral-700' : 'cursor-not-allowed text-neutral-400'}`}>
                <input type='checkbox' disabled={!can.status} checked={form.isActive} onChange={(event) => update({ isActive: event.target.checked })} className='size-4 accent-brand-600' />
                Account is active
              </label>
              {can.access && (
                <>
                  <Field label='Roles' hint='Roles at or above your own priority are locked.'>
                    <Checklist
                      items={roles.map((role) => ({ id: role.id, label: role.name, hint: `Priority ${role.priority}`, assignable: role.assignable }))}
                      selected={form.roleIds}
                      onChange={(roleIds) => update({ roleIds })}
                      isLocked={(role) => !role.assignable}
                      empty='No roles exist yet.' />
                  </Field>
                  <Field label='Direct permissions' hint='You can only grant permissions you hold yourself.'>
                    <Checklist
                      items={permissions.map((permission) => ({ id: permission.id, label: permission.action_name, grantable: permission.grantable }))}
                      selected={form.permissionIds}
                      onChange={(permissionIds) => update({ permissionIds })}
                      isLocked={(permission) => !permission.grantable && !user.permission_ids.includes(permission.id)}
                      empty='No permissions are registered yet.' />
                  </Field>
                </>
              )}
            </div>
            <DialogActions error={error}>
              <Button tone='secondary' onClick={close}>Cancel</Button>
              <Button type='submit' disabled={pending}>{pending ? 'Saving…' : 'Save changes'}</Button>
            </DialogActions>
          </form>
        )}
      </Dialog>

      <ConfirmDialog
        open={dialog === 'delete'}
        onClose={close}
        title='Delete user'
        confirmLabel='Delete user'
        onConfirm={() => submit(`/api/users/${user.id}`, 'DELETE')}
        pending={pending}
        error={error}>
        <span className='font-medium text-neutral-900'>{user.name ?? user.email}</span> ({user.email}) will lose access immediately. This cannot be undone.
      </ConfirmDialog>
    </span>
  );
};

export default UserActions;
