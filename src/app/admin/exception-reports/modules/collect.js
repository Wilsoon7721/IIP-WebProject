import { documentPrefix, withAwsSession } from '@/app/admin/exception-reports/modules/aws';
import { parseTextract } from '@/app/admin/exception-reports/modules/reading';
import { endFlow, logAudit } from '@/lib/audit';
import { GetDocumentAnalysisCommand } from '@aws-sdk/client-textract';

/** Saves a finished Textract job's reading once, from either the webhook or a poll */
export const collectReading = async (sql, upload, userId) => {
  const { id } = upload;
  const resource = { table: 'reports.uploads', id };
  return withAwsSession(sql, { id: userId }, { type: 'reports.read', prefix: documentPrefix(id), resource, flowId: upload.read_flow_id }, async ({ flowId, textract }) => {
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
    const [claimed] = await sql`
      UPDATE reports.uploads SET read_status = ${read ? 'READ' : 'FAILED'}, page_count = ${pages}, read_at = now(), reading = ${reading && JSON.stringify(reading)}::jsonb
      WHERE id = ${id} AND read_status = 'READING' RETURNING id
    `;
    if (claimed)
      await sql.transaction([
        logAudit(sql, {
          flowId,
          action: read ? 'DOCUMENT_READ' : 'DOCUMENT_READ_FAILED',
          outcome: read ? 'success' : 'failure',
          userId,
          resource,
          diff: { pages: { to: pages }, lines: { to: reading?.lines.length ?? null }, ...(!read && { reason: { to: job.StatusMessage ?? job.JobStatus } }) }
        }),
        endFlow(sql, flowId, read ? 'succeeded' : 'failed')
      ]);

    return { id, status: read ? 'READ' : 'FAILED', pages, reading };
  });
};

/** Marks a job failed when its result couldn't be fetched */
export const failReading = (sql, id) => sql`UPDATE reports.uploads SET read_status = 'FAILED' WHERE id = ${id} AND read_status = 'READING'`;
