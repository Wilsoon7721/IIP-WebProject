import { SETTINGS } from '@/app/admin/expense-claims/modules/rules';
import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

/** Changes the exchange-rate tolerance or the monthly paid reading limit */
export const PATCH = async (request) => {
  const user = await getUser();
  if (!hasPermission(user, 'claims.approve')) return deny(user, { type: 'claims.settings', permission: 'claims.approve' });

  const body = await request.json().catch(() => null);
  const setting = SETTINGS[body?.key];
  const value = Number(body?.value);
  if (!setting) return Response.json({ error: 'Unknown setting' }, { status: 400 });
  if (!Number.isFinite(value) || value < setting.min || value > setting.max) return Response.json({ error: `${setting.label} must be between ${setting.min} and ${setting.max}` }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const [existing] = await sql`SELECT value::float FROM claims.settings WHERE key = ${body.key}`;
  await sql.transaction([
    sql`INSERT INTO claims.settings (key, value, updated_by, updated_at) VALUES (${body.key}, ${value}, ${user.id}, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    ...auditAction(sql, user, { type: 'claims.settings', action: 'CLAIM_SETTING_CHANGED', diff: { [body.key]: { from: existing?.value ?? null, to: value } } })
  ]);
  return Response.json({ key: body.key, value });
};
