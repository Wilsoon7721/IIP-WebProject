import { endFlow, logAudit, sweepObservatory } from '@/lib/audit';
import { createSession, hashPassword, PASSWORD_MAX_LENGTH, verifyPassword } from '@/lib/auth';
import { blindIndex } from '@/lib/crypto';
import { neon } from '@neondatabase/serverless';
import { after } from 'next/server';
import { randomUUID } from 'node:crypto';

/** Failures allowed per 15-minute window before a 15-minute lockout. */
const LIMITS = { email: 5, ip: 20 };
const ATTEMPTS_PER_IP = 30;

const invalid = () => Response.json({ error: 'Invalid email or password' }, { status: 401 });

export async function POST(request) {
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';

  if (!email || !password) return Response.json({ error: 'Email and password are required' }, { status: 400 });
  if (email.length > 255 || password.length > PASSWORD_MAX_LENGTH) return invalid();

  // First X-Forwarded-For hop is set by the hosting platform; without one, all clients share a bucket.
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';
  const keys = { email: `email:${blindIndex(email, 'auth.ratelimiter.email')}`, ip: `ip:${blindIndex(ip, 'auth.ratelimiter.ip')}` };
  const attemptsKey = `attempts:${blindIndex(ip, 'auth.ratelimiter.ip')}`;
  const sql = neon(process.env.DATABASE_URL);

  // Attempts on one email within a rate-limit window share an auth.login flow, kept on its ratelimiter row.
  const [{ throttled, locked, flow_id: flowId }] = await sql`
    WITH attempt AS (
      INSERT INTO auth.ratelimiter AS t (key) VALUES (${attemptsKey})
      ON CONFLICT (key) DO UPDATE SET
        failures = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN 1 ELSE t.failures + 1 END,
        window_started_at = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN now() ELSE t.window_started_at END
      RETURNING failures > ${ATTEMPTS_PER_IP} AS throttled
    ),
    prev AS (SELECT flow_id, window_started_at > now() - interval '15 minutes' AS live FROM auth.ratelimiter WHERE key = ${keys.email}),
    stale AS (UPDATE observatory.flows SET status = 'abandoned', ended_at = now() WHERE status = 'open' AND id = (SELECT flow_id FROM prev WHERE NOT live)),
    fresh AS (
      INSERT INTO observatory.flows (id, type, origin) SELECT ${randomUUID()}, 'auth.login', 'server'
      WHERE NOT EXISTS (SELECT 1 FROM prev WHERE live AND flow_id IS NOT NULL) AND NOT (SELECT throttled FROM attempt) RETURNING id
    )
    SELECT (SELECT throttled FROM attempt) AS throttled, EXISTS (SELECT 1 FROM auth.ratelimiter WHERE key IN (${keys.email}, ${keys.ip}) AND locked_until > now()) AS locked,
      COALESCE((SELECT id FROM fresh), (SELECT flow_id FROM prev)) AS flow_id
  `;
  if (throttled) return Response.json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' }, { status: 429 });
  if (locked) {
    await sql.transaction([logAudit(sql, { flowId, action: 'LOGIN_BLOCKED', outcome: 'denied' }), endFlow(sql, flowId, 'failed')]);
    return Response.json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' }, { status: 429 });
  }

  const [user] = await sql`SELECT id, password_hash, is_active FROM auth.users WHERE email_blind_index = ${blindIndex(email, 'auth.users.email')}`;
  const { valid, rehash } = await verifyPassword(password, user?.is_active ? user.password_hash : null);
  const resource = user ? { table: 'auth.users', id: user.id } : null;

  if (!valid) {
    const lockedBy = await Promise.all(
      Object.entries(keys).map(async ([kind, key]) => {
        const [{ failures }] = await sql`
        INSERT INTO auth.ratelimiter AS t (key, flow_id) VALUES (${key}, ${kind === 'email' ? flowId : null})
        ON CONFLICT (key) DO UPDATE SET
          failures = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN 1 ELSE t.failures + 1 END,
          window_started_at = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN now() ELSE t.window_started_at END,
          flow_id = COALESCE(EXCLUDED.flow_id, t.flow_id)
        RETURNING failures
      `;
        if (failures < LIMITS[kind]) return null;

        await sql`UPDATE auth.ratelimiter SET failures = 0, window_started_at = now(), locked_until = now() + interval '15 minutes' WHERE key = ${key}`;
        return kind;
      })
    ).then((kinds) => kinds.filter(Boolean));

    await sql.transaction([
      logAudit(sql, { flowId, action: 'LOGIN_FAILED', outcome: 'failure', resource }),
      ...(lockedBy.length ? [logAudit(sql, { flowId, action: 'LOGIN_LOCKED', outcome: 'denied', resource, diff: { locked_by: { to: lockedBy } } }), endFlow(sql, flowId, 'failed')] : [])
    ]);
    return invalid();
  }

  const upgradedHash = rehash ? await hashPassword(password) : null;
  await Promise.all([
    sql`DELETE FROM auth.ratelimiter WHERE key = ${keys.email}`,
    upgradedHash && sql`UPDATE auth.users SET password_hash = ${upgradedHash} WHERE id = ${user.id}`,
    sql.transaction([logAudit(sql, { flowId, action: 'LOGIN_SUCCESS', userId: user.id, resource }), endFlow(sql, flowId, 'succeeded', { userId: user.id })])
  ]);
  await createSession(user.id, { parentFlowId: flowId });
  after(() => sweepObservatory(sql).catch((error) => console.error('Observatory sweep failed:', error)));
  return Response.json({ ok: true });
}
