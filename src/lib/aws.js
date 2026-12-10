import { endFlow, logAudit, startFlow } from '@/lib/audit';
import { S3Client } from '@aws-sdk/client-s3';
import { TextractClient } from '@aws-sdk/client-textract';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { randomUUID } from 'node:crypto';

/** Per-request role sessions for one section; `actions` are its extra non-S3 permissions, `passRole` a role it hands to AWS */
export const awsSection = ({ region, bucket, roleArn, actions, passRole = null }) => {
  const storage = { bucket, roleName: roleArn?.split('/').pop() ?? null, configured: Boolean(region && bucket && roleArn) };

  /** Scopes a session to one prefix's files */
  const sessionPolicy = (prefix) =>
    JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject'], Resource: `arn:aws:s3:::${bucket}/${prefix}*` },
        { Effect: 'Allow', Action: actions, Resource: '*' },
        ...(passRole ? [{ Effect: 'Allow', Action: 'iam:PassRole', Resource: passRole }] : [])
      ]
    });

  /** Runs `work` with clients whose session is named after an audit flow */
  const withAwsSession = async (sql, user, { type, prefix, resource = null, flowId = null }, work) => {
    const id = flowId ?? randomUUID();
    if (!flowId) await startFlow(sql, type, { id, userId: user?.id ?? null, parentFlowId: user?.parent_flow_id ?? null }).query;

    const credentials = fromTemporaryCredentials({ params: { RoleArn: roleArn, RoleSessionName: id, DurationSeconds: 900, Policy: sessionPolicy(prefix) }, clientConfig: { region } });
    try {
      return await work({ flowId: id, s3: new S3Client({ region, credentials }), textract: new TextractClient({ region, credentials }) });
    } catch (error) {
      await sql.transaction([
        logAudit(sql, { flowId: id, action: 'AWS_REQUEST_FAILED', outcome: 'failure', userId: user?.id ?? null, resource, diff: { error: { to: error.name ?? 'Error' } } }),
        endFlow(sql, id, 'failed')
      ]);
      throw error;
    }
  };

  return { storage, withAwsSession };
};
