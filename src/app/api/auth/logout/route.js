import { hashToken, SESSION_COOKIE } from '@/lib/auth';
import { neon } from '@neondatabase/serverless';
import { cookies } from 'next/headers';

export async function POST() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    const sql = neon(process.env.DATABASE_URL);
    await sql`DELETE FROM auth.sessions WHERE token_hash = ${hashToken(token)}`;
  }

  store.delete(SESSION_COOKIE);
  return new Response(null, { status: 204 });
}
