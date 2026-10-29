'use client';

import Dialog, { Button, ConfirmDialog, DialogActions, DialogColumn, Field, INPUT, PermissionPicker, useSubmit } from '@/components/Dialog';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

/** Details on the left (with an optional delete) and grouped permissions on the right, shared by create and edit */
const RoleFields = ({ form, update, minPriority = null, maxPriority, editable, permissions, isLocked, onDelete, deleteLock }) => {
  const lockedFields = ['name', 'description', 'priority'].filter((field) => !editable[field]);
  return (
    <div className='min-h-0 flex-1 divide-y divide-neutral-200 overflow-y-auto text-left lg:grid lg:grid-cols-[22rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:divide-x lg:divide-y-0 lg:overflow-hidden'>
      <DialogColumn notices={[lockedFields.length > 0 && `${new Intl.ListFormat('en').format(lockedFields).replace(/^./, (letter) => letter.toUpperCase())} ${lockedFields.length === 1 ? 'is' : 'are'} locked.`, onDelete && deleteLock]}>
        <h3 className='text-xs font-semibold uppercase tracking-wider text-neutral-500'>Details</h3>
        <Field label='Name'>
          <input required maxLength={50} disabled={!editable.name} value={form.name} onChange={(event) => update({ name: event.target.value })} className={INPUT} />
        </Field>
        <Field label='Description'>
          <textarea rows={3} disabled={!editable.description} value={form.description} onChange={(event) => update({ description: event.target.value })} className={INPUT} />
        </Field>
        <Field label='Priority' hint={`Higher outranks lower. Must be ${minPriority === null ? 'at most' : `between ${minPriority} and`} ${maxPriority}.`}>
          <input type='number' required step={1} min={minPriority ?? undefined} max={maxPriority} disabled={!editable.priority} value={form.priority} onChange={(event) => update({ priority: event.target.value })} className={INPUT} />
        </Field>
        {onDelete && (
          <div className='border-t border-neutral-200 pt-5'>
            <Button tone='secondary' title={deleteLock || undefined} disabled={Boolean(deleteLock)} onClick={onDelete} className='w-full text-red-600 hover:bg-red-50'>
              <Trash2 className='size-4' />
              Delete role
            </Button>
          </div>
        )}
      </DialogColumn>
      <DialogColumn notices={[!editable.permissions && 'Permissions are locked.']}>
        <div className='flex items-baseline justify-between gap-3'>
          <h3 className='text-xs font-semibold uppercase tracking-wider text-neutral-500'>Permissions</h3>
          <span className='text-xs text-neutral-500'>{form.permissionIds.length} selected</span>
        </div>
        {editable.permissions && <p className='text-xs text-neutral-500'>You can only grant permissions you hold yourself.</p>}
        <PermissionPicker permissions={permissions} selected={form.permissionIds} onChange={(permissionIds) => update({ permissionIds })} isLocked={(permission) => !editable.permissions || isLocked(permission)} />
      </DialogColumn>
    </div>
  );
};

export const CreateRoleButton = ({ maxPriority, permissions }) => {
  const [form, setForm] = useState(null);
  const close = () => setForm(null);
  const { submit, status, pending, error, reset } = useSubmit(close);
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
      <Dialog wide open={form !== null} onClose={close} title='New role' flow='roles.create'>
        <form
          className='flex min-h-0 flex-1 flex-col'
          onSubmit={(event) => {
            event.preventDefault();
            submit('/api/roles', 'POST', { name: form.name, description: form.description || null, priority: Number(form.priority), permissionIds: form.permissionIds }, { closeAfter: 1000 });
          }}>
          <RoleFields form={form} update={update} maxPriority={maxPriority} editable={{ name: true, description: true, priority: true, permissions: true }} permissions={permissions} isLocked={(permission) => !permission.grantable} />
          <DialogActions status={status} error={error}>
            <Button tone='secondary' onClick={close}>
              Cancel
            </Button>
            <Button type='submit' disabled={pending}>
              Create role
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
};

/** Edit and delete buttons for one role. `can` says what the viewer can change and `locks` what safeguards block */
const RoleActions = ({ role, can, locks, maxPriority, permissions }) => {
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState(null);
  const close = () => setDialog(null);
  const { submit, status, pending, error, reset } = useSubmit(close);
  const update = (changes) => setForm((current) => ({ ...current, ...changes }));
  const canEdit = can.name || can.description || can.priority || can.permissions;
  const confirmDelete = () => {
    reset();
    setDialog('delete');
  };

  if (!canEdit && !can.delete) return null;

  const changes = form && {
    ...(can.name && form.name !== role.name && { name: form.name }),
    ...(can.description && form.description !== (role.description ?? '') && { description: form.description || null }),
    ...(can.priority && Number(form.priority) !== role.priority && { priority: Number(form.priority) }),
    ...(can.permissions && (form.permissionIds.length !== role.permission_ids.length || form.permissionIds.some((id) => !role.permission_ids.includes(id))) && { permissionIds: form.permissionIds })
  };

  return (
    <span className='inline-flex gap-1'>
      {canEdit && (
        <Button
          tone='ghost'
          data-track='roles.edit'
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
        <Button tone='ghost' data-track='roles.delete' aria-label={`Delete ${role.name}`} title={locks.delete || undefined} disabled={Boolean(locks.delete)} className='px-2 py-1.5 hover:text-red-600' onClick={confirmDelete}>
          <Trash2 className='size-4' />
        </Button>
      )}

      <Dialog wide open={dialog === 'edit'} onClose={close} title={`Edit ${role.name}`} flow='roles.edit'>
        <form
          className='flex min-h-0 flex-1 flex-col'
          onSubmit={(event) => {
            event.preventDefault();
            submit(`/api/roles/${role.id}`, 'PATCH', changes, { closeAfter: 1000 });
          }}>
          <RoleFields
            form={form}
            update={update}
            minPriority={locks.minPriority}
            maxPriority={maxPriority}
            editable={can}
            permissions={permissions}
            isLocked={(permission) => !permission.grantable && !role.permission_ids.includes(permission.id)}
            onDelete={can.delete ? confirmDelete : null}
            deleteLock={locks.delete} />
          <DialogActions status={status} error={error}>
            <Button tone='secondary' onClick={close}>
              Cancel
            </Button>
            <Button type='submit' disabled={pending || Object.keys(changes ?? {}).length === 0}>
              Save changes
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      <ConfirmDialog open={dialog === 'delete'} onClose={close} title='Delete role' flow='roles.delete' confirmLabel='Delete role' onConfirm={() => submit(`/api/roles/${role.id}`, 'DELETE')} pending={pending} status={status} error={error}>
        <span className='font-medium text-neutral-900'>{role.name}</span> will be removed from {role.user_count === 1 ? '1 user' : `${role.user_count} users`}, who lose the permissions it grants. This cannot be undone.
      </ConfirmDialog>
    </span>
  );
};

export default RoleActions;
