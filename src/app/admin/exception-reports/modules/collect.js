import { documentPrefix, withAwsSession } from '@/app/admin/exception-reports/modules/aws';
import { parseTextract } from '@/app/admin/exception-reports/modules/reading';
import { GetDocumentAnalysisCommand } from '@aws-sdk/client-textract';

/** Saves a finished Textract job's reading and audit atomically, from either the webhook or a poll */
export const collectReading = async (sql, upload, userId) => {
  const { id } = upload;
  const resource = { table: 'reports.uploads', id };
  return withAwsSession(sql, { id: userId }, { type: 'reports.read', prefix: documentPrefix(id), resource, flowId: upload.read_flow_id, closeOnFailure: false }, async ({ flowId, textract }) => {
    const job = await textract.send(new GetDocumentAnalysisCommand({ JobId: upload.textract_job_id, MaxResults: 1 }));
    if (job.JobStatus === 'IN_PROGRESS') return { id, status: 'READING' };

    const read = job.JobStatus === 'SUCCEEDED';
    const pages = job.DocumentMetadata?.Pages ?? null;
    const blocks = [];
    let token;
    while (read) {
      const page = await textract.send(new GetDocumentAnalysisCommand({ JobId: upload.textract_job_id, MaxResults: 1000, NextToken: token }));
      blocks.push(...page.Blocks);
      token = page.NextToken;
      if (!token) break;
    }
    const aliases = read ? await sql`SELECT alias, grade FROM reports.item_aliases` : [];
    const reading = read ? parseTextract(blocks, { kind: upload.kind, hasText: Boolean(upload.has_text), aliases }) : null;
    const diff = { pages: { to: pages }, lines: { to: reading?.lines.length ?? null }, ...(!read && { reason: { to: job.StatusMessage ?? job.JobStatus } }) };
    const [claimed] = await sql`
      WITH claimed AS (
        UPDATE reports.uploads SET read_status = ${read ? 'READ' : 'FAILED'}, page_count = ${pages}, read_at = now(), reading = ${reading && JSON.stringify(reading)}::jsonb
        WHERE id = ${id} AND read_status = 'READING' AND textract_job_id = ${upload.textract_job_id}
        RETURNING id, read_status::text AS status, page_count AS pages, reading
      ), audited AS (
        INSERT INTO observatory.audit_logs (flow_id, action, outcome, user_id, resource_table, resource_id, diff)
        SELECT ${flowId}, ${read ? 'DOCUMENT_READ' : 'DOCUMENT_READ_FAILED'}, ${read ? 'success' : 'failure'}, ${userId}, 'reports.uploads', id, ${JSON.stringify(diff)}::jsonb
        FROM claimed
      ), ended AS (
        UPDATE observatory.flows SET status = ${read ? 'succeeded' : 'failed'}, ended_at = now()
        WHERE id = ${flowId} AND status = 'open' AND EXISTS (SELECT 1 FROM claimed)
      )
      SELECT status, pages, reading FROM claimed
    `;
    if (claimed) return { id, ...claimed };

    const [current] = await sql`SELECT read_status::text AS status, page_count AS pages, reading FROM reports.uploads WHERE id = ${id}`;
    return current ? { id, ...current } : { id, status: 'FAILED', pages: null, reading: null };
  });
};
