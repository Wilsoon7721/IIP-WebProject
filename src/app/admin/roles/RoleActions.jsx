'use client';

import Dialog, { Button, Checklist, ConfirmDialog, DialogActions, Field, INPUT, useSubmit } from '@/components/Dialog';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

/** Name, description, priority and permission fields shared by the create and edit dialogs. */
const RoleFields = ({ form, update, maxPriority, editable, permissions, isLocked }) => {
  return (
    <div className='max-h-[60vh] space-y-4 overflow-y-auto px-5 py-4 text-left'>
      <Field label='Name'>
        <input required maxLength={50} disabled={!editable.name} value={form.name} onChange={(event) => update({ name: event.target.value })} className={INPUT} />
      </Field>
      <Field label='Description'>
        <textarea rows={2} disabled={!editable.description} value={form.description} onChange={(event) => update({ description: event.target.value })} className={INPUT} />
      </Field>
      <Field label='Priority' hint={`Higher outranks lower. Must be at most ${maxPriority}, below your own role.`}>
        <input type='number' required step={1} max={maxPriority} disabled={!editable.priority} value={form.priority} onChange={(event) => update({ priority: event.target.value })} className={INPUT} />
      </Field>
      <Field label='Permissions' hint='You can only grant permissions you hold yourself.'>
        <Checklist
          items={permissions.map((permission) => ({ id: permission.id, label: permission.action_name, grantable: permission.grantable }))}
          selected={form.permissionIds}
          onChange={(permissionIds) => update({ permissionIds })}
          isLocked={(permission) => !editable.permissions || isLocked(permission)}
          empty='No permissions are registered yet.' />
      </Field>
    </div>
  );
};

export const CreateRoleButton = ({ maxPriority, permissions }) => {
  const [form, setForm] = useState(null);
  const close = () => setForm(null);
  const { submit, pending, error, reset } = useSubmit(close);
  const update = (changes) => setForm((current) => ({ ...current, ...changes }));

  return (
    <>
      <Button
        onClick={() => {
          setForm({ name: '', description: '', priority: String(Math.min(0, maxPriority)), permissionIds: [] });
          reset();
        }}>
        <Plus className='size-4' />
        New role
      </Button>
      <Dialog open={form !== null} onClose={close} title='New role'>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit('/api/roles', 'POST', { name: form.name, description: form.description || null, priority: Number(form.priority), permissionIds: form.permissionIds });
          }}>
          <RoleFields form={form} update={update} maxPriority={maxPriority} editable={{ name: true, description: true, priority: true, permissions: true }} permissions={permissions} isLocked={(permission) => !permission.grantable} />
          <DialogActions error={error}>
            <Button tone='secondary' onClick={close}>Cancel</Button>
            <Button type='submit' disabled={pending}>{pending ? 'Creating…' : 'Create role'}</Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
};

/** Edit and delete buttons for one role; `can` says which parts the signed-in user may change. */
const RoleActions = ({ role, can, maxPriority, permissions }) => {
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState(null);
  const close = () => setDialog(null);
  const { submit, pending, error, reset } = useSubmit(close);
  const update = (changes) => setForm((current) => ({ ...current, ...changes }));

  const canEdit = can.name || can.description || can.priority || can.permissions;

  if (!canEdit && !can.delete) return null;

  return (
    <span className='inline-flex gap-1'>
      {canEdit && (
        <Button
          tone='ghost'
          aria-label={`Edit ${role.name}`}
          className='px-2 py-1.5'
          onClick={() => {
            setForm({ name: role.name, description: role.description ?? '', priority: String(role.priority), permissionIds: role.permission_ids });
            reset();
            setDialog('edit');
          }}>
          <Pencil className='size-4' />
        </Button>
      )}
      {can.delete && (
        <Button
          tone='ghost'
          aria-label={`Delete ${role.name}`}
          className='px-2 py-1.5 hover:text-red-600'
          onClick={() => {
            reset();
            setDialog('delete');
          }}>
          <Trash2 className='size-4' />
        </Button>
      )}

      <Dialog open={dialog === 'edit'} onClose={close} title={`Edit ${role.name}`}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(`/api/roles/${role.id}`, 'PATCH', {
              ...(can.name && form.name !== role.name && { name: form.name }),
              ...(can.description && form.description !== (role.description ?? '') && { description: form.description || null }),
              ...(can.priority && Number(form.priority) !== role.priority && { priority: Number(form.priority) }),
              ...(can.permissions && { permissionIds: form.permissionIds })
            });
          }}>
          <RoleFields
            form={form}
            update={update}
            maxPriority={maxPriority}
            editable={can}
            permissions={permissions}
            isLocked={(permission) => !permission.grantable && !role.permission_ids.includes(permission.id)} />
          <DialogActions error={error}>
            <Button tone='secondary' onClick={close}>Cancel</Button>
            <Button type='submit' disabled={pending}>{pending ? 'Saving…' : 'Save changes'}</Button>
          </DialogActions>
        </form>
      </Dialog>

      <ConfirmDialog
        open={dialog === 'delete'}
        onClose={close}
        title='Delete role'
        confirmLabel='Delete role'
        onConfirm={() => submit(`/api/roles/${role.id}`, 'DELETE')}
        pending={pending}
        error={error}>
        <span className='font-medium text-neutral-900'>{role.name}</span> will be removed from {role.user_count === 1 ? '1 user' : `${role.user_count} users`}, who lose the permissions it grants. This cannot be undone.
      </ConfirmDialog>
    </span>
  );
};

export default RoleActions;
