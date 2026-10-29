import { endFlow, logAudit, sweepRatelimiter } from '@/lib/audit';
import { createSession, hashPassword, hashToken, PASSWORD_MAX_LENGTH } from '@/lib/auth';
import { blindIndex, decrypt } from '@/lib/crypto';
import { neon } from '@neondatabase/serverless';
import { after } from 'next/server';

const PASSWORD_MIN_LENGTH = 12;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

// Per 15 minute limits
const LIMITS = { invite: 5, ip: 10 };

const expired = () => Response.json({ error: 'This invite link is invalid or has expired' }, { status: 410 });

/** Details the invite page needs, or 410 when the link can't be used */
export async function GET(_request, { params }) {
  const { token } = await params;
  if (!TOKEN.test(token)) return expired();

  const sql = neon(process.env.DATABASE_URL);
  const [invite] = await sql`
    SELECT u.id, u.name, u.email_ciphertext, u.email_encrypted_dek, i.expires_at
    FROM auth.user_invites i JOIN auth.users u ON u.id = i.user_id
    WHERE i.token_hash = ${hashToken(token)} AND i.used_at IS NULL AND i.expires_at > now() AND COALESCE(u.password_hash, '') = '' AND u.is_active
  `;
  if (!invite) return expired();

  const email = decrypt({ ciphertext: invite.email_ciphertext, encryptedDek: invite.email_encrypted_dek }, `auth.users.email:${invite.id}`);
  return Response.json({ email, name: invite.name, expires_at: invite.expires_at, password_min_length: PASSWORD_MIN_LENGTH }, { headers: { 'Cache-Control': 'no-store' } });
}

/** Sets the user's name and password, consumes the invite then signs them in */
export async function POST(request, { params }) {
  const { token } = await params;
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const password = body?.password;

  if (!name || name.length > 255) return Response.json({ error: 'Name is required and must be at most 255 characters' }, { status: 400 });
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) return Response.json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` }, { status: 400 });
  if (password.length > PASSWORD_MAX_LENGTH) return Response.json({ error: `Password must be at most ${PASSWORD_MAX_LENGTH} characters` }, { status: 400 });
  if (password !== body.confirmPassword) return Response.json({ error: 'Passwords do not match' }, { status: 400 });
  if (!TOKEN.test(token)) return expired();

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';
  const keys = { invite: `invite:${hashToken(token)}`, ip: `invite-ip:${blindIndex(ip, 'auth.ratelimiter.invite-ip')}` };
  const sql = neon(process.env.DATABASE_URL);

  const [attempt] = await sql`
    WITH ip AS (
      INSERT INTO auth.ratelimiter AS t (key) VALUES (${keys.ip})
      ON CONFLICT (key) DO UPDATE SET
        failures = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN 1 ELSE t.failures + 1 END,
        window_started_at = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN now() ELSE t.window_started_at END
      RETURNING failures
    ),
    usable AS (
      SELECT 1 FROM auth.user_invites i JOIN auth.users u ON u.id = i.user_id
      WHERE i.token_hash = ${hashToken(token)} AND i.used_at IS NULL AND i.expires_at > now() AND COALESCE(u.password_hash, '') = '' AND u.is_active
    ),
    invite AS (
      INSERT INTO auth.ratelimiter AS t (key) SELECT ${keys.invite}
      WHERE EXISTS (SELECT 1 FROM usable) AND (SELECT failures FROM ip) <= ${LIMITS.ip}
      ON CONFLICT (key) DO UPDATE SET
        failures = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN 1 ELSE t.failures + 1 END,
        window_started_at = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN now() ELSE t.window_started_at END
      RETURNING failures
    )
    SELECT (SELECT failures FROM ip) AS ip, (SELECT failures FROM invite) AS invite, EXISTS (SELECT 1 FROM usable) AS usable
  `;

  if (attempt.ip === 1) after(() => sweepRatelimiter(sql).catch((error) => console.error('Rate limiter sweep failed:', error)));
  if (attempt.ip > LIMITS.ip || attempt.invite > LIMITS.invite) return Response.json({ error: 'Too many attempts. Try again in 15 minutes.' }, { status: 429 });
  if (!attempt.usable) return expired();

  const passwordHash = await hashPassword(password);
  const [user] = await sql`
    WITH i AS (
      UPDATE auth.user_invites SET used_at = now()
      WHERE token_hash = ${hashToken(token)} AND used_at IS NULL AND expires_at > now()
      RETURNING user_id, flow_id
    ) UPDATE auth.users u SET name = ${name}, password_hash = ${passwordHash} FROM i WHERE u.id = i.user_id AND COALESCE(u.password_hash, '') = '' AND u.is_active RETURNING u.id, i.flow_id`;
  if (!user) {
    const [invite] = await sql`SELECT user_id, flow_id FROM auth.user_invites WHERE token_hash = ${hashToken(token)} AND flow_id IS NOT NULL`;
    if (invite) await logAudit(sql, { flowId: invite.flow_id, action: 'INVITE_ACCEPT_FAILED', outcome: 'failure', resource: { table: 'auth.users', id: invite.user_id } });

    return expired();
  }

  if (user.flow_id)
    await sql.transaction([logAudit(sql, { flowId: user.flow_id, action: 'INVITE_ACCEPTED', userId: user.id, resource: { table: 'auth.users', id: user.id }, diff: { name: { redacted: true } } }), endFlow(sql, user.flow_id, 'succeeded')]);

  await sql`DELETE FROM auth.ratelimiter WHERE key = ${keys.invite}`;
  await createSession(user.id, { parentFlowId: user.flow_id });
  return Response.json({ ok: true });
}
