import { readRule } from '@/app/admin/expense-claims/modules/rules';
import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

/** Adds a GST treatment for a claim code and/or vendor */
export const POST = async (request) => {
  const user = await getUser();
  if (!hasPermission(user, 'claims.approve')) return deny(user, { type: 'claims.rules', permission: 'claims.approve' });

  const { rule, error } = readRule(await request.json().catch(() => null));
  if (error) return Response.json({ error }, { status: 400 });

  const sql = neon(process.env.DATABASE_URL);
  const id = randomUUID();
  try {
    await sql.transaction([
      sql`INSERT INTO claims.gst_rules (id, claim_code, vendor_pattern, treatment, note, updated_by) VALUES (${id}, ${rule.claim_code}, ${rule.vendor_pattern}, ${rule.treatment}, ${rule.note}, ${user.id})`,
      ...auditAction(sql, user, { type: 'claims.rules', action: 'GST_RULE_ADDED', resource: { table: 'claims.gst_rules', id }, diff: Object.fromEntries(Object.entries(rule).map(([key, value]) => [key, { to: value }])) })
    ]);
  } catch (failure) {
    if (failure?.code === '23505') return Response.json({ error: 'A rule for this claim code and vendor already exists' }, { status: 409 });

    throw failure;
  }
  return Response.json({ id }, { status: 201 });
};
