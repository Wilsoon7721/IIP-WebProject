import { UUID } from '@/app/admin/expense-claims/modules/aws';
import { readRule } from '@/app/admin/expense-claims/modules/rules';
import { auditAction } from '@/lib/audit';
import { deny, getUser, hasPermission } from '@/lib/permissions';
import { neon } from '@neondatabase/serverless';

const notFound = () => Response.json({ error: 'Rule not found' }, { status: 404 });

const load = async (id, type) => {
  if (!UUID.test(id)) return { error: notFound() };

  const user = await getUser();
  if (!hasPermission(user, 'claims.approve')) return { error: await deny(user, { type, permission: 'claims.approve', resource: { table: 'claims.gst_rules', id } }) };

  const sql = neon(process.env.DATABASE_URL);
  const [existing] = await sql`SELECT claim_code, vendor_pattern, treatment::text, note FROM claims.gst_rules WHERE id = ${id}`;
  return existing ? { user, sql, existing } : { error: notFound() };
};

/** Changes a rule */
export const PATCH = async (request, { params }) => {
  const { id } = await params;
  const { user, sql, existing, error: failed } = await load(id, 'claims.rules');
  if (failed) return failed;

  const { rule, error } = readRule(await request.json().catch(() => null));
  if (error) return Response.json({ error }, { status: 400 });

  const diff = Object.fromEntries(
    Object.entries(rule)
      .filter(([key, value]) => existing[key] !== value)
      .map(([key, value]) => [key, { from: existing[key], to: value }])
  );
  try {
    await sql.transaction([
      sql`UPDATE claims.gst_rules SET claim_code = ${rule.claim_code}, vendor_pattern = ${rule.vendor_pattern}, treatment = ${rule.treatment}, note = ${rule.note}, updated_by = ${user.id}, updated_at = now() WHERE id = ${id}`,
      ...auditAction(sql, user, { type: 'claims.rules', action: 'GST_RULE_CHANGED', resource: { table: 'claims.gst_rules', id }, diff })
    ]);
  } catch (failure) {
    if (failure?.code === '23505') return Response.json({ error: 'A rule for this claim code and vendor already exists' }, { status: 409 });

    throw failure;
  }
  return Response.json({ id });
};

export const DELETE = async (request, { params }) => {
  const { id } = await params;
  const { user, sql, existing, error } = await load(id, 'claims.rules');
  if (error) return error;

  await sql.transaction([
    sql`DELETE FROM claims.gst_rules WHERE id = ${id}`,
    ...auditAction(sql, user, { type: 'claims.rules', action: 'GST_RULE_DELETED', resource: { table: 'claims.gst_rules', id }, diff: Object.fromEntries(Object.entries(existing).map(([key, value]) => [key, { from: value }])) })
  ]);
  return Response.json({ id });
};
