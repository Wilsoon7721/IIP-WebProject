import { createVerify } from 'node:crypto';

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const SIGNED = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
  UnsubscribeConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
};
const certificates = new Map();

const fromSns = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && SNS_HOST.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
};

const certificate = async (url) => {
  if (!certificates.has(url.href)) certificates.set(url.href, fetch(url).then((response) => (response.ok ? response.text() : Promise.reject(new Error('Certificate unavailable')))));

  return certificates.get(url.href).catch((error) => {
    certificates.delete(url.href);
    throw error;
  });
};

/** Reads an SNS POST from the given topic, confirming subscriptions. Returns the message or null */
export const readSnsMessage = async (request, topicArn) => {
  const message = await request.json().catch(() => null);
  const fields = SIGNED[message?.Type];
  const certUrl = fromSns(message?.SigningCertURL);
  if (!fields || !certUrl || !certUrl.pathname.endsWith('.pem') || !topicArn || message.TopicArn !== topicArn) return null;

  const signed = fields.filter((field) => message[field] != null).map((field) => `${field}\n${message[field]}\n`).join('');
  const verifier = createVerify(message.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(signed);
  const valid = await certificate(certUrl).then((pem) => verifier.verify(pem, message.Signature, 'base64')).catch(() => false);
  if (!valid) return null;

  if (message.Type === 'SubscriptionConfirmation') {
    const confirm = fromSns(message.SubscribeURL);
    if (confirm) await fetch(confirm).catch(() => null);
  }

  return message;
};
