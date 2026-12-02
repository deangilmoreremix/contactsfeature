/**
 * Webhook Signature Validation
 * 
 * Provides signature validation for various email providers including:
 * - AgentMail
 * - SendGrid
 * - Mailgun
 * - Postmark
 * - AWS SES
 */

import { createHmac, createVerify, timingSafeEqual, X509Certificate } from 'crypto';
import { logger } from '../core/logger';

/** Accepted clock skew / replay window for HMAC style providers. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;
/** SNS retries deliveries for a while, so its window is wider. */
const SNS_TIMESTAMP_TOLERANCE_SECONDS = 15 * 60;

/** Constant-time string comparison (lengths are compared first, which only reveals the length). */
function safeCompare(a: string, b: string): boolean {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Parses seconds or milliseconds since the epoch; returns seconds or null when not a number. */
function toEpochSeconds(value: string | undefined): number | null {
  if (value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function timestampFresh(epochSeconds: number | null, toleranceSeconds = WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS): boolean {
  if (epochSeconds === null) return false;
  return Math.abs(Math.floor(Date.now() / 1000) - epochSeconds) <= toleranceSeconds;
}

// Configuration for webhook secrets
interface WebhookConfig {
  agentmailSecret?: string;
  sendgridSecret?: string;
  mailgunSecret?: string;
  postmarkSecret?: string;
  sesSecret?: string;
}

// Get secrets from environment
function getWebhookSecrets(): WebhookConfig {
  return {
    agentmailSecret: process.env['AGENTMAIL_WEBHOOK_SECRET'],
    sendgridSecret: process.env['SENDGRID_WEBHOOK_SECRET'],
    mailgunSecret: process.env['MAILGUN_WEBHOOK_SECRET'],
    postmarkSecret: process.env['POSTMARK_WEBHOOK_SECRET'],
    sesSecret: process.env['SES_WEBHOOK_SECRET']
  };
}

/**
 * Webhook request data structure
 */
export interface WebhookRequest {
  headers: Record<string, string | undefined>;
  body: string;
  rawBody?: Buffer;
}

/**
 * Validation result
 */
export interface ValidationResult {
  valid: boolean;
  provider?: string;
  error?: string;
  timestamp?: number;
}

/**
 * Email providers supported
 */
export type EmailProvider = 'agentmail' | 'sendgrid' | 'mailgun' | 'postmark' | 'ses';

/**
 * Validate webhook signature based on provider
 */
export function validateWebhookSignature(
  req: WebhookRequest,
  provider: EmailProvider
): ValidationResult {
  const secrets = getWebhookSecrets();
  
  switch (provider) {
    case 'agentmail':
      return validateAgentMailSignature(req, secrets.agentmailSecret);
    case 'sendgrid':
      return validateSendGridSignature(req, secrets.sendgridSecret);
    case 'mailgun':
      return validateMailgunSignature(req, secrets.mailgunSecret);
    case 'postmark':
      return validatePostmarkSignature(req, secrets.postmarkSecret);
    case 'ses':
      return validateSESSignature(req, secrets.sesSecret);
    default:
      return { valid: false, error: `Unknown provider: ${provider}` };
  }
}

/**
 * Auto-detect provider from headers and validate
 */
export function autoValidateWebhook(req: WebhookRequest): ValidationResult {
  const { headers } = req;
  
  // Check for provider-specific headers
  if (headers['x-agentmail-signature']) {
    return validateWebhookSignature(req, 'agentmail');
  }
  if (headers['x-sg-signature'] || headers['x-smtpapi']) {
    return validateWebhookSignature(req, 'sendgrid');
  }
  if (headers['x-mailgun-signature']) {
    return validateWebhookSignature(req, 'mailgun');
  }
  if (headers['x-postmark-signature']) {
    return validateWebhookSignature(req, 'postmark');
  }
  if (headers['x-amz-sns-message-type']) {
    return validateWebhookSignature(req, 'ses');
  }
  
  // Try to detect from content-type
  const contentType = headers['content-type'] || '';
  if (contentType.includes('application/json')) {
    // Default to agentmail for JSON payloads without specific signature
    const secrets = getWebhookSecrets();
    if (secrets.agentmailSecret) {
      return validateWebhookSignature(req, 'agentmail');
    }
  }
  
  return { valid: false, error: 'Unable to detect provider or no signature present' };
}

// ============================================================================
// Provider-specific validation implementations
// ============================================================================

/**
 * Validate AgentMail webhook signature
 * Uses HMAC-SHA256 signature in X-AgentMail-Signature header
 */
function validateAgentMailSignature(
  req: WebhookRequest,
  secret?: string
): ValidationResult {
  const signature = req.headers['x-agentmail-signature'];
  const timestamp = req.headers['x-agentmail-timestamp'];
  
  if (!secret) {
    logger.warn('AgentMail webhook secret not configured');
    return { valid: false, error: 'Webhook secret not configured' };
  }
  
  if (!signature) {
    return { valid: false, error: 'Missing X-AgentMail-Signature header' };
  }
  
  const ts = toEpochSeconds(timestamp as string | undefined);
  if (!timestampFresh(ts)) {
    return { valid: false, error: 'Missing or stale timestamp' };
  }

  try {
    // Signature payload: timestamp + "." + body
    const payload = `${timestamp}.${req.body}`;
    const expectedSignature = createHmac('sha256', secret).update(payload).digest('hex');
    const valid = safeCompare(String(signature).toLowerCase(), expectedSignature);

    if (!valid) {
      // Never log the expected (or provided) signature.
      logger.warn('AgentMail signature validation failed');
    }

    return {
      valid,
      provider: 'agentmail',
      timestamp: ts ?? undefined,
      error: valid ? undefined : 'Invalid signature'
    };
  } catch (error) {
    logger.error('Error validating AgentMail signature', { message: error instanceof Error ? error.message : 'unknown' });
    return { valid: false, error: 'Signature validation error' };
  }
}

/**
 * Validate SendGrid webhook signature
 * Uses HMAC-SHA256 signature in X-SendGrid-Signature header
 */
function validateSendGridSignature(
  req: WebhookRequest,
  secret?: string
): ValidationResult {
  const signature = req.headers['x-sg-signature'];
  const timestamp = req.headers['x-sg-timestamp'];
  
  if (!secret) {
    logger.warn('SendGrid webhook secret not configured');
    return { valid: false, error: 'Webhook secret not configured' };
  }
  
  if (!signature) {
    return { valid: false, error: 'Missing X-SendGrid-Signature header' };
  }
  
  const ts = toEpochSeconds(timestamp as string | undefined);
  if (!timestampFresh(ts)) {
    return { valid: false, error: 'Missing or stale timestamp' };
  }

  try {
    // SendGrid uses: timestamp + "." + body (base64 HMAC)
    const payload = `${timestamp}.${req.body}`;
    const expectedSignature = createHmac('sha256', secret).update(payload).digest('base64');
    const valid = safeCompare(String(signature), expectedSignature);

    if (!valid) {
      logger.warn('SendGrid signature validation failed');
    }

    return {
      valid,
      provider: 'sendgrid',
      timestamp: ts ?? undefined,
      error: valid ? undefined : 'Invalid signature'
    };
  } catch (error) {
    logger.error('Error validating SendGrid signature', { message: error instanceof Error ? error.message : 'unknown' });
    return { valid: false, error: 'Signature validation error' };
  }
}

/**
 * Validate Mailgun webhook signature
 * Uses HMAC-SHA256 with token and timestamp
 */
function validateMailgunSignature(
  req: WebhookRequest,
  secret?: string
): ValidationResult {
  const signature = req.headers['x-mailgun-signature'];
  const timestamp = req.headers['x-mailgun-timestamp'];
  const token = req.headers['x-mailgun-token'];
  
  if (!secret) {
    logger.warn('Mailgun webhook secret not configured');
    return { valid: false, error: 'Webhook secret not configured' };
  }
  
  // Mailgun uses a different validation approach
  // It requires: timestamp + token (from form body or headers)
  if (!signature || !timestamp) {
    return { valid: false, error: 'Missing Mailgun signature headers' };
  }
  
  const ts = toEpochSeconds(timestamp as string | undefined);
  if (!timestampFresh(ts)) {
    return { valid: false, error: 'Missing or stale timestamp' };
  }
  if (!token) {
    return { valid: false, error: 'Missing Mailgun token' };
  }

  try {
    // HMAC-SHA256(secret, timestamp + token)
    const expectedSignature = createHmac('sha256', secret)
      .update(String(timestamp) + String(token))
      .digest('hex');
    const valid = safeCompare(String(signature).toLowerCase(), expectedSignature);

    if (!valid) {
      logger.warn('Mailgun signature validation failed');
    }

    return {
      valid,
      provider: 'mailgun',
      timestamp: ts ?? undefined,
      error: valid ? undefined : 'Invalid signature'
    };
  } catch (error) {
    logger.error('Error validating Mailgun signature', { message: error instanceof Error ? error.message : 'unknown' });
    return { valid: false, error: 'Signature validation error' };
  }
}

/**
 * Validate Postmark webhook signature
 * Uses HMAC-SHA256 with X-Postmark-Signature header
 */
function validatePostmarkSignature(
  req: WebhookRequest,
  secret?: string
): ValidationResult {
  const signature = req.headers['x-postmark-signature'];
  
  if (!secret) {
    logger.warn('Postmark webhook secret not configured');
    return { valid: false, error: 'Webhook secret not configured' };
  }
  
  if (!signature) {
    return { valid: false, error: 'Missing X-Postmark-Signature header' };
  }
  
  try {
    // Compute expected signature: HMAC-SHA256(secret, body)
    const expectedSignature = createHmac('sha256', secret)
      .update(req.body)
      .digest('base64');
    
    const valid = safeCompare(String(signature), expectedSignature);
    
    if (!valid) {
      logger.warn('Postmark signature validation failed');
    }
    
    return {
      valid,
      provider: 'postmark',
      error: valid ? undefined : 'Invalid signature'
    };
  } catch (error) {
    logger.error('Error validating Postmark signature', { message: error instanceof Error ? error.message : 'unknown' });
    return { valid: false, error: 'Signature validation error' };
  }
}

/**
 * AWS SNS (SES event publishing) certificate handling.
 *
 * validateWebhookSignature is synchronous, so the signing certificate must already be available: either pinned via
 * SES_SNS_CERT_PEM, or fetched earlier with `prefetchSnsCertificate(SigningCertURL)` (which only accepts https URLs on
 * sns.<region>.amazonaws.com[.cn]). Without a certificate the request is rejected (fail closed).
 */
const SNS_CERT_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const snsCertCache = new Map<string, string>();

export function isTrustedSnsCertUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && SNS_CERT_HOST.test(url.hostname) && url.pathname.endsWith('.pem') && !url.port;
  } catch {
    return false;
  }
}

/** Fetches and caches the SNS signing certificate for a (trusted) SigningCertURL. Call before validating. */
export async function prefetchSnsCertificate(certUrl: string): Promise<boolean> {
  if (!isTrustedSnsCertUrl(certUrl)) return false;
  if (snsCertCache.has(certUrl)) return true;
  try {
    const res = await fetch(certUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return false;
    const pem = await res.text();
    const cert = new X509Certificate(pem);
    const now = Date.now();
    if (new Date(cert.validFrom).getTime() > now || new Date(cert.validTo).getTime() < now) return false;
    snsCertCache.set(certUrl, pem);
    return true;
  } catch {
    return false;
  }
}

/** Canonical string-to-sign for an SNS message (AWS documentation, "Verifying the signatures of Amazon SNS messages"). */
function snsStringToSign(msg: Record<string, any>): string | null {
  const type = msg['Type'];
  let fields: string[];
  if (type === 'Notification') {
    fields = ['Message', 'MessageId', ...(msg['Subject'] !== undefined ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type'];
  } else if (type === 'SubscriptionConfirmation' || type === 'UnsubscribeConfirmation') {
    fields = ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  } else {
    return null;
  }
  let out = '';
  for (const f of fields) {
    if (typeof msg[f] !== 'string') return null;
    out += `${f}\n${msg[f]}\n`;
  }
  return out;
}

function validateSESSignature(
  req: WebhookRequest,
  _secret?: string
): ValidationResult {
  const snsMessageType = req.headers['x-amz-sns-message-type'];
  if (!snsMessageType) {
    return { valid: false, error: 'Not an SNS message' };
  }

  try {
    const body = JSON.parse(req.body);

    if (body.SignatureVersion !== '1' && body.SignatureVersion !== '2') {
      return { valid: false, error: 'Unsupported SNS SignatureVersion' };
    }
    if (typeof body.Signature !== 'string' || typeof body.SigningCertURL !== 'string') {
      return { valid: false, error: 'Invalid SNS message format' };
    }
    if (!isTrustedSnsCertUrl(body.SigningCertURL)) {
      return { valid: false, error: 'Untrusted SigningCertURL' };
    }

    // Replay window on the message timestamp.
    const ts = Math.floor(new Date(body.Timestamp).getTime() / 1000);
    if (!Number.isFinite(ts) || !timestampFresh(ts, SNS_TIMESTAMP_TOLERANCE_SECONDS)) {
      return { valid: false, error: 'Missing or stale timestamp' };
    }

    // Optional topic pinning.
    const expectedTopic = process.env['SES_SNS_TOPIC_ARN'];
    if (expectedTopic && body.TopicArn !== expectedTopic) {
      return { valid: false, error: 'Unexpected SNS topic' };
    }

    const pem = process.env['SES_SNS_CERT_PEM'] || snsCertCache.get(body.SigningCertURL);
    if (!pem) {
      return { valid: false, error: 'SNS signing certificate not available' };
    }

    const stringToSign = snsStringToSign(body);
    if (stringToSign === null) {
      return { valid: false, error: 'Invalid SNS message format' };
    }

    const verifier = createVerify(body.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
    verifier.update(stringToSign, 'utf8');
    const valid = verifier.verify(pem, body.Signature, 'base64');

    if (!valid) {
      logger.warn('SES/SNS signature validation failed');
    }

    return {
      valid,
      provider: 'ses',
      timestamp: ts,
      error: valid ? undefined : 'Invalid signature'
    };
  } catch (error) {
    logger.error('Error validating SES signature', { message: error instanceof Error ? error.message : 'unknown' });
    return { valid: false, error: 'Signature validation error' };
  }
}

/**
 * Generate a webhook signature for outgoing webhooks (for testing)
 */
export function generateWebhookSignature(
  body: string,
  secret: string,
  timestamp?: number
): { signature: string; timestamp: number } {
  const ts = timestamp || Math.floor(Date.now() / 1000);
  const payload = `${ts}.${body}`;
  
  const signature = createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  
  return { signature, timestamp: ts };
}

/**
 * Middleware helper for Express.js
 */
export function createWebhookValidationMiddleware(provider: EmailProvider) {
  return (req: any, res: any, next: any) => {
    const webhookReq: WebhookRequest = {
      headers: req.headers,
      body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body),
      rawBody: req.rawBody
    };
    
    const result = validateWebhookSignature(webhookReq, provider);
    
    if (!result.valid) {
      logger.warn('Webhook validation failed', {
        provider,
        reason: result.error,
        path: req.path
      });
      return res.status(401).json({ error: 'Invalid signature' });
    }
    
    // Attach validation result to request
    req.webhookValidation = result;
    next();
  };
}
