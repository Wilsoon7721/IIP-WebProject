import { randomUUID } from 'node:crypto';

const SENSITIVE = /email|password|token|secret|dek|ciphertext/i;
const CLICKSTREAM_RETENTION_DAYS = 90;

/** Returns a new flow's id with its insert query to allow batching */
export const startFlow = (sql, type, { id = randomUUID(), userId = null, parentFlowId = null, status = 'open' } = {}) => ({
  id,
  query: sql`INSERT INTO observatory.flows (id, type, origin, user_id, parent_flow_id, status, ended_at) VALUES (${id}, ${type}, 'server', ${userId}, ${parentFlowId}, ${status}, CASE WHEN ${status} = 'open' THEN NULL ELSE now() END)`
});

/** Closes an open flow */
export const endFlow = (sql, flowId, status, { userId = null } = {}) => sql`UPDATE observatory.flows SET status = ${status}, ended_at = now(), user_id = COALESCE(${userId}, user_id) WHERE id = ${flowId} AND status = 'open'`;

/** 1 audit event: `diff` is `{ field: { from, to } }` */
export const logAudit = (sql, { flowId, action, userId = null, resource = null, diff = null, outcome = 'success' }) => {
  const safeDiff = diff && Object.fromEntries(Object.entries(diff).filter(([key]) => !SENSITIVE.test(key)));
  return sql`
    INSERT INTO observatory.audit_logs (flow_id, action, outcome, user_id, resource_table, resource_id, diff)
    VALUES (${flowId}, ${action}, ${outcome}, ${userId}, ${resource?.table ?? null}, ${resource?.id ?? null}, ${safeDiff ? JSON.stringify(safeDiff) : null}::jsonb)
  `;
};

/** A finished single-event flow for an admin action, nested under the user's dialog flow or else their session flow */
export const auditAction = (sql, user, { type, action, resource, diff, status = 'succeeded', outcome = 'success' }) => {
  const flow = startFlow(sql, type, { userId: user.id, parentFlowId: user.parent_flow_id ?? null, status });
  return [flow.query, logAudit(sql, { flowId: flow.id, action, outcome, userId: user.id, resource, diff })];
};

/** Drops rate-limiter rows whose window and lockout have both ended */
export const sweepRatelimiter = (sql) => sql`DELETE FROM auth.ratelimiter WHERE window_started_at <= now() - interval '15 minutes' AND (locked_until IS NULL OR locked_until <= now())`;

/** Expires sessions and rate limits, abandons flows that can no longer finish and drops old clickstream; run after each login */
export const sweepObservatory = (sql) =>
  sql.transaction([
    sql`DELETE FROM auth.sessions WHERE expires_at <= now()`,
    sweepRatelimiter(sql),
    sql`
      UPDATE observatory.flows f SET status = 'abandoned', ended_at = now() WHERE f.status = 'open' AND CASE f.type
        WHEN 'auth.session' THEN NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.flow_id = f.id AND s.expires_at > now())
        WHEN 'users.invite' THEN NOT EXISTS (SELECT 1 FROM auth.user_invites i WHERE i.flow_id = f.id AND i.used_at IS NULL AND i.expires_at > now())
        ELSE f.started_at < now() - interval '1 day'
      END
    `,
    sql`DELETE FROM observatory.clickstream_events WHERE timestamp < now() - make_interval(days => ${CLICKSTREAM_RETENTION_DAYS})`
  ]);
