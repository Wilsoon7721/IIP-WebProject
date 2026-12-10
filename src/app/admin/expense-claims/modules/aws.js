import { awsSection } from '@/lib/aws';

const { REPORTS_AWS_REGION: region, REPORTS_BUCKET: bucket, CLAIMS_ROLE_ARN: roleArn, TEXTRACT_TOPIC_ARN: topicArn, TEXTRACT_PUBLISH_ROLE_ARN: publishRoleArn } = process.env;

export const notifications = { topicArn, configured: Boolean(topicArn && publishRoleArn), channel: { SNSTopicArn: topicArn, RoleArn: publishRoleArn } };
export const { storage, withAwsSession } = awsSection({
  region,
  bucket,
  roleArn,
  actions: ['textract:StartExpenseAnalysis', 'textract:GetExpenseAnalysis'],
  passRole: notifications.configured ? publishRoleArn : null
});
export const receiptPrefix = (receiptId) => `claims/${receiptId}/`;
export const reportPrefix = (runId) => `claims/runs/${runId}/`;

/** Expense analysis list price per page, in US dollars */
export const PAGE_COST_USD = 0.01;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_BYTES = 8 * 1024 * 1024;

const startsWith = (hex) => (body) => body.subarray(0, hex.length / 2).toString('hex') === hex;

/** Accepted files by extension, each with a check of its first bytes */
export const REPORT_TYPES = {
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', looksRight: startsWith('504b0304') },
  csv: { mime: 'text/csv', looksRight: (body) => !body.subarray(0, 4096).includes(0) }
};
export const RECEIPT_TYPES = {
  pdf: { mime: 'application/pdf', looksRight: startsWith('255044462d') },
  png: { mime: 'image/png', looksRight: startsWith('89504e470d0a1a0a') },
  jpg: { mime: 'image/jpeg', looksRight: startsWith('ffd8ff') },
  jpeg: { mime: 'image/jpeg', looksRight: startsWith('ffd8ff') }
};

/** The file's bytes and type, or an error response */
export const readUpload = async (file, types) => {
  if (!(file instanceof File)) return { error: Response.json({ error: 'A file is required' }, { status: 400 }) };

  const extension = file.name.split('.').pop().toLowerCase();
  const type = types[extension];
  if (!type) return { error: Response.json({ error: `.${extension} files can't be used here.` }, { status: 400 }) };
  if (file.size === 0) return { error: Response.json({ error: 'This file is empty.' }, { status: 400 }) };
  if (file.size > MAX_BYTES) return { error: Response.json({ error: 'The limit is 8 MB.' }, { status: 413 }) };

  const body = Buffer.from(await file.arrayBuffer());
  if (!type.looksRight(body)) return { error: Response.json({ error: `This file isn't a valid .${extension} file.` }, { status: 400 }) };

  return { body, extension, type, fileName: file.name.slice(0, 255) };
};
