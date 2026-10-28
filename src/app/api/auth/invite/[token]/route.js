import { createSession, hashPassword, hashToken, PASSWORD_MAX_LENGTH } from '@/lib/auth';
import { decrypt } from '@/lib/crypto';
import { neon } from '@neondatabase/serverless';

const PASSWORD_MIN_LENGTH = 12;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const expired = () => Response.json({ error: 'This invite link is invalid or has expired' }, { status: 410 });

/** Details the invite page needs, or 410 when the link can't be used. */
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

/** Sets the user's name and password, consumes the invite in one statement, then signs them in. */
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

  const sql = neon(process.env.DATABASE_URL);
  const [user] = await sql`
    WITH i AS (
      UPDATE auth.user_invites SET used_at = now()
      WHERE token_hash = ${hashToken(token)} AND used_at IS NULL AND expires_at > now()
      RETURNING user_id
    )
    UPDATE auth.users u SET name = ${name}, password_hash = ${await hashPassword(password)}
    FROM i WHERE u.id = i.user_id AND COALESCE(u.password_hash, '') = '' AND u.is_active
    RETURNING u.id
  `;
  if (!user) return expired();

  await createSession(user.id);
  return Response.json({ ok: true });
}
