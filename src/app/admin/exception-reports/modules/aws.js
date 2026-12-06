import { endFlow, logAudit, startFlow } from '@/lib/audit';
import { S3Client } from '@aws-sdk/client-s3';
import { TextractClient } from '@aws-sdk/client-textract';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { randomUUID } from 'node:crypto';

const { REPORTS_AWS_REGION: region, REPORTS_BUCKET: bucket, REPORTS_ROLE_ARN: roleArn, TEXTRACT_TOPIC_ARN: topicArn, TEXTRACT_PUBLISH_ROLE_ARN: publishRoleArn } = process.env;

export const storage = { bucket, configured: Boolean(region && bucket && roleArn) };
export const notifications = { topicArn, configured: Boolean(topicArn && publishRoleArn), channel: { SNSTopicArn: topicArn, RoleArn: publishRoleArn } };
export const documentPrefix = (uploadId) => `documents/${uploadId}/`;

/** Scopes a session to one upload's files */
const sessionPolicy = (prefix) =>
  JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject'], Resource: `arn:aws:s3:::${bucket}/${prefix}*` },
      { Effect: 'Allow', Action: ['textract:StartDocumentAnalysis', 'textract:GetDocumentAnalysis'], Resource: '*' },
      ...(notifications.configured ? [{ Effect: 'Allow', Action: 'iam:PassRole', Resource: publishRoleArn }] : [])
    ]
  });

export const withAwsSession = async (sql, user, { type, prefix, resource = null, flowId = null, closeOnFailure = !flowId }, work) => {
  const id = flowId ?? randomUUID();
  if (!flowId) await startFlow(sql, type, { id, userId: user?.id ?? null, parentFlowId: user?.parent_flow_id ?? null }).query;

  const credentials = fromTemporaryCredentials({ params: { RoleArn: roleArn, RoleSessionName: id, DurationSeconds: 900, Policy: sessionPolicy(prefix) }, clientConfig: { region } });
  try {
    return await work({ flowId: id, s3: new S3Client({ region, credentials }), textract: new TextractClient({ region, credentials }) });
  } catch (error) {
    const queries = [logAudit(sql, { flowId: id, action: 'AWS_REQUEST_FAILED', outcome: 'failure', userId: user?.id ?? null, resource, diff: { error: { to: error.name ?? 'Error' } } })];
    if (closeOnFailure) queries.push(endFlow(sql, id, 'failed'));

    await sql.transaction(queries);
    throw error;
  }
};
