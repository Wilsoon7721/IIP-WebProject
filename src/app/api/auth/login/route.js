import { createSession, hashPassword, PASSWORD_MAX_LENGTH, verifyPassword } from '@/lib/auth';
import { blindIndex } from '@/lib/crypto';
import { neon } from '@neondatabase/serverless';

/** Failures allowed per 15-minute window before a 15-minute lockout. */
const LIMITS = { email: 5, ip: 20 };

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
  const sql = neon(process.env.DATABASE_URL);

  const [{ locked }] = await sql`SELECT EXISTS (SELECT 1 FROM auth.ratelimiter WHERE key IN (${keys.email}, ${keys.ip}) AND locked_until > now()) AS locked`;
  if (locked) return Response.json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' }, { status: 429 });

  const [user] = await sql`SELECT id, password_hash, is_active FROM auth.users WHERE email_blind_index = ${blindIndex(email, 'auth.users.email')}`;
  const { valid, rehash } = await verifyPassword(password, user?.is_active ? user.password_hash : null);

  if (!valid) {
    await Promise.all(
      Object.entries(keys).map(async ([kind, key]) => {
        const [{ failures }] = await sql`
        INSERT INTO auth.ratelimiter AS t (key) VALUES (${key})
        ON CONFLICT (key) DO UPDATE SET
          failures = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN 1 ELSE t.failures + 1 END,
          window_started_at = CASE WHEN t.window_started_at <= now() - interval '15 minutes' THEN now() ELSE t.window_started_at END
        RETURNING failures
      `;
        if (failures >= LIMITS[kind]) await sql`UPDATE auth.ratelimiter SET failures = 0, window_started_at = now(), locked_until = now() + interval '15 minutes' WHERE key = ${key}`;
      })
    );
    return invalid();
  }

  const upgradedHash = rehash ? await hashPassword(password) : null;
  await Promise.all([
    sql`DELETE FROM auth.ratelimiter WHERE key = ${keys.email}`,
    upgradedHash && sql`UPDATE auth.users SET password_hash = ${upgradedHash} WHERE id = ${user.id}`,
    createSession(user.id)
  ]);
  return Response.json({ ok: true });
}
