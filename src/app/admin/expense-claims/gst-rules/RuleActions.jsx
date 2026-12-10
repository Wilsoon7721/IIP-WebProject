'use client';

import Dialog, { Button, ConfirmDialog, DialogActions, Field, INPUT, useSubmit } from '@/components/Dialog';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { SETTINGS, TREATMENTS } from '../modules/rules';

const EMPTY = { claimCode: '', vendorPattern: '', treatment: 'STANDARD', note: '' };

/** Add or edit a GST rule */
export const RuleDialogButton = ({ rule = null }) => {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(close);
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  return (
    <>
      {rule
        ? (
          <Button
            tone='ghost'
            data-track='expense-claims.rule-edit'
            className='px-2 py-1 text-xs'
            onClick={() => {
              setForm({ claimCode: rule.claim_code ?? '', vendorPattern: rule.vendor_pattern ?? '', treatment: rule.treatment, note: rule.note ?? '' });
              reset();
              setOpen(true);
            }}>
            <Pencil className='size-3.5' />
            Edit
          </Button>
        )
        : (
          <Button
            data-track='expense-claims.rule-add'
            onClick={() => {
              setForm(EMPTY);
              reset();
              setOpen(true);
            }}>
            <Plus className='size-4' />
            Add rule
          </Button>
        )}
      <Dialog open={open} onClose={close} title={rule ? 'Edit GST rule' : 'Add a GST rule'} flow='claims.rules'>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(rule ? `/api/claims/gst-rules/${rule.id}` : '/api/claims/gst-rules', rule ? 'PATCH' : 'POST', form, { closeAfter: 800 });
          }}>
          <div className='space-y-4 px-5 py-4'>
            <div className='grid gap-4 sm:grid-cols-2'>
              <Field label='Claim code' hint='As in InfoTech, such as TAXI'>
                <input value={form.claimCode} onChange={set('claimCode')} maxLength={50} className={`${INPUT} font-mono uppercase`} />
              </Field>
              <Field label='Vendor name contains' hint='Optional, such as Grab'>
                <input value={form.vendorPattern} onChange={set('vendorPattern')} maxLength={255} className={INPUT} />
              </Field>
            </div>
            <Field label='GST treatment'>
              <select value={form.treatment} onChange={set('treatment')} className={`${INPUT} cursor-pointer`}>
                {Object.entries(TREATMENTS).map(([value, [label, hint]]) => <option key={value} value={value}>{`${label}: ${hint}`}</option>)}
              </select>
            </Field>
            <Field label='Note' hint='Shown on the flags this rule raises.'>
              <textarea rows={2} maxLength={500} value={form.note} onChange={set('note')} className={INPUT} />
            </Field>
          </div>
          <DialogActions status={status} error={error}>
            <Button tone='secondary' onClick={close}>
              Cancel
            </Button>
            <Button type='submit' disabled={pending || (!form.claimCode.trim() && !form.vendorPattern.trim())}>
              {rule ? 'Save rule' : 'Add rule'}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
};

export const DeleteRuleButton = ({ rule }) => {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(close);

  return (
    <>
      <Button
        tone='ghost'
        data-track='expense-claims.rule-delete'
        className='px-2 py-1 text-xs text-red-700'
        onClick={() => {
          reset();
          setOpen(true);
        }}>
        <Trash2 className='size-3.5' />
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        onClose={close}
        title='Delete this GST rule?'
        flow='claims.rules'
        confirmLabel='Delete rule'
        pending={pending}
        status={status}
        error={error}
        onConfirm={() => submit(`/api/claims/gst-rules/${rule.id}`, 'DELETE', null, { closeAfter: 800 })}>
        {`Claims with ${rule.claim_code ?? rule.vendor_pattern} will be checked on the receipt's evidence alone. The deletion is kept in the audit log.`}
      </ConfirmDialog>
    </>
  );
};

export const SettingButton = ({ settingKey, value }) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const close = () => setOpen(false);
  const { submit, status, pending, error, reset } = useSubmit(close);
  const setting = SETTINGS[settingKey];

  return (
    <>
      <Button
        tone='ghost'
        data-track='expense-claims.setting-edit'
        className='px-2 py-1 text-xs'
        onClick={() => {
          setDraft(String(value));
          reset();
          setOpen(true);
        }}>
        <Pencil className='size-3.5' />
        Change
      </Button>
      <Dialog open={open} onClose={close} title={setting.label} flow='claims.settings'>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit('/api/claims/settings', 'PATCH', { key: settingKey, value: Number(draft) }, { closeAfter: 800 });
          }}>
          <div className='px-5 py-4'>
            <Field label={`${setting.label} (${setting.unit})`} hint={`Between ${setting.min} and ${setting.max}.`}>
              <input type='number' step='0.01' min={setting.min} max={setting.max} required value={draft} onChange={(event) => setDraft(event.target.value)} className={INPUT} />
            </Field>
          </div>
          <DialogActions status={status} error={error}>
            <Button tone='secondary' onClick={close}>
              Cancel
            </Button>
            <Button type='submit' disabled={pending}>
              Save
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
};
