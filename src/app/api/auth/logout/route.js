import { endFlow, logAudit } from '@/lib/audit';
import { hashToken, SESSION_COOKIE } from '@/lib/auth';
import { neon } from '@neondatabase/serverless';
import { cookies } from 'next/headers';

export async function POST() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    const sql = neon(process.env.DATABASE_URL);
    const [session] = await sql`DELETE FROM auth.sessions WHERE token_hash = ${hashToken(token)} RETURNING user_id, flow_id`;
    if (session?.flow_id)
      await sql.transaction([
        logAudit(sql, { flowId: session.flow_id, action: 'SESSION_REVOKED', userId: session.user_id, resource: { table: 'auth.users', id: session.user_id } }),
        endFlow(sql, session.flow_id, 'succeeded')
      ]);
  }

  store.delete(SESSION_COOKIE);
  return new Response(null, { status: 204 });
}
