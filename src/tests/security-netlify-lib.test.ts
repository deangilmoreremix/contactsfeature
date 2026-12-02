import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac, createSign, generateKeyPairSync } from 'crypto';

const executeTool = vi.fn(async (_s: string, _m: string, args: unknown) => ({ ok: true, args }));
const inserts: any[] = [];
let contactRow: any = null;

vi.mock('../../lib/core/mcpExecutor', () => ({ executeTool: (...a: any[]) => (executeTool as any)(...a) }));
vi.mock('../../lib/events/eventBus', () => ({ eventBus: { emit: vi.fn() }, EventType: {} }));
vi.mock('../../lib/core/supabaseClient', () => ({
  supabase: {
    from: (table: string) => {
      const b: any = {
        select: () => b, eq: () => b,
        maybeSingle: async () => ({ data: table === 'contacts' ? contactRow : null, error: null }),
        insert: async (row: any) => { inserts.push({ table, row }); return { error: null }; },
      };
      return b;
    },
  },
}));

import { openaiFunctionRouter } from '../../lib/core/openaiFunctionRouter';
import { validateWebhookSignature, autoValidateWebhook } from '../../lib/events/webhookValidation';
import { validateEmailWebhookSignature } from '../../lib/events/webhookHandlers';
import { loadDealContext } from '../../lib/heatmap/computeDealRisk';
import { createVideoScript } from '../../lib/video/createVideoScript';
import { runVoiceAgent } from '../../lib/voice/voiceAgent';

const ctx = { userId: 'user-1', contactId: 'contact-1' };

describe('openaiFunctionRouter: model-chosen identity is never trusted', () => {
  beforeEach(() => { inserts.length = 0; executeTool.mockClear(); contactRow = { id: 'contact-1', email: 'Owner@Example.com', user_id: 'user-1' }; });

  it('refuses to queue an email to a recipient other than the owned contact', async () => {
    await expect(openaiFunctionRouter('send_email', { to: 'attacker@evil.test', subject: 's', body: 'b' }, ctx)).rejects.toThrow(/contact on file/);
    expect(inserts).toHaveLength(0);
  });

  it('binds contact_id / user_id from the run context and escapes model markup', async () => {
    await openaiFunctionRouter('send_email', { to: 'owner@example.com', contact_id: 'someone-else', user_id: 'evil', subject: 'Hi\r\nBcc: x@y.z', body: '<img src=x onerror=1>' }, ctx);
    expect(inserts).toHaveLength(1);
    const row = inserts[0].row;
    expect(row).toMatchObject({ contact_id: 'contact-1', user_id: 'user-1', to_email: 'Owner@Example.com', status: 'queued' });
    expect(row.subject).not.toMatch(/[\r\n]/);
    expect(row.body_html).not.toContain('<img');
  });

  it('overrides ids on MCP tool calls and fails without a run context', async () => {
    await openaiFunctionRouter('save_activity', { contact_id: 'victim', user_id: 'evil', cid: 'victim', activity: { a: 1 } }, ctx);
    expect(executeTool.mock.calls[0][2]).toMatchObject({ contact_id: 'contact-1', cid: 'contact-1', lead_id: 'contact-1', user_id: 'user-1', activity: { a: 1 } });
    await expect(openaiFunctionRouter('save_activity', { contact_id: 'victim' })).rejects.toThrow(/run context/);
  });
});

describe('webhook signature validators', () => {
  const now = () => Math.floor(Date.now() / 1000);
  afterEach(() => {
    for (const k of ['AGENTMAIL_WEBHOOK_SECRET', 'SENDGRID_WEBHOOK_SECRET', 'MAILGUN_WEBHOOK_SECRET', 'POSTMARK_WEBHOOK_SECRET', 'SES_SNS_CERT_PEM']) delete process.env[k];
  });

  it('AgentMail: needs a fresh timestamp, signature over timestamp.body', () => {
    process.env['AGENTMAIL_WEBHOOK_SECRET'] = 's';
    const body = '{"x":1}';
    const sign = (ts: number) => createHmac('sha256', 's').update(`${ts}.${body}`).digest('hex');
    const ok = validateWebhookSignature({ headers: { 'x-agentmail-signature': sign(now()), 'x-agentmail-timestamp': String(now()) }, body }, 'agentmail');
    expect(ok.valid).toBe(true);
    const old = now() - 3600;
    expect(validateWebhookSignature({ headers: { 'x-agentmail-signature': sign(old), 'x-agentmail-timestamp': String(old) }, body }, 'agentmail').valid).toBe(false);
    expect(validateWebhookSignature({ headers: { 'x-agentmail-signature': sign(now()) }, body }, 'agentmail').valid).toBe(false); // no timestamp
  });

  it('SendGrid / Mailgun / Postmark verify and reject tampering', () => {
    process.env['SENDGRID_WEBHOOK_SECRET'] = 'sg'; process.env['MAILGUN_WEBHOOK_SECRET'] = 'mg'; process.env['POSTMARK_WEBHOOK_SECRET'] = 'pm';
    const body = '{"y":2}';
    const ts = String(now());
    const sg = createHmac('sha256', 'sg').update(`${ts}.${body}`).digest('base64');
    expect(validateWebhookSignature({ headers: { 'x-sg-signature': sg, 'x-sg-timestamp': ts }, body }, 'sendgrid').valid).toBe(true);
    expect(validateWebhookSignature({ headers: { 'x-sg-signature': sg, 'x-sg-timestamp': ts }, body: '{"y":3}' }, 'sendgrid').valid).toBe(false);
    const mg = createHmac('sha256', 'mg').update(ts + 'tok').digest('hex');
    expect(validateWebhookSignature({ headers: { 'x-mailgun-signature': mg, 'x-mailgun-timestamp': ts, 'x-mailgun-token': 'tok' }, body }, 'mailgun').valid).toBe(true);
    expect(validateWebhookSignature({ headers: { 'x-mailgun-signature': mg, 'x-mailgun-timestamp': ts, 'x-mailgun-token': 'other' }, body }, 'mailgun').valid).toBe(false);
    const pm = createHmac('sha256', 'pm').update(body).digest('base64');
    expect(validateWebhookSignature({ headers: { 'x-postmark-signature': pm }, body }, 'postmark').valid).toBe(true);
    expect(validateWebhookSignature({ headers: { 'x-postmark-signature': 'AAAA' }, body }, 'postmark').valid).toBe(false);
  });

  it('SES/SNS: really verifies the signature (and rejects forged ones / missing certificate)', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const msg: Record<string, string> = {
      Type: 'Notification', MessageId: 'm1', TopicArn: 'arn:aws:sns:us-east-1:1:t', Message: '{"eventType":"Delivery"}',
      Timestamp: new Date().toISOString(), SignatureVersion: '2',
      SigningCertURL: 'https://sns.us-east-1.amazonaws.com/cert.pem',
    };
    const toSign = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map((k) => `${k}\n${msg[k]}\n`).join('');
    msg['Signature'] = createSign('RSA-SHA256').update(toSign).sign(privateKey, 'base64');
    const req = { headers: { 'x-amz-sns-message-type': 'Notification' }, body: JSON.stringify(msg) };

    expect(validateWebhookSignature(req, 'ses').valid).toBe(false); // no certificate available: fail closed
    process.env['SES_SNS_CERT_PEM'] = publicKey.export({ type: 'spki', format: 'pem' }) as string;
    expect(validateWebhookSignature(req, 'ses').valid).toBe(true);
    const forged = { ...req, body: JSON.stringify({ ...msg, Message: '{"eventType":"Bounce"}' }) };
    expect(validateWebhookSignature(forged, 'ses').valid).toBe(false);
    const evilCert = { ...req, body: JSON.stringify({ ...msg, SigningCertURL: 'https://evil.example/cert.pem' }) };
    expect(validateWebhookSignature(evilCert, 'ses').valid).toBe(false);
    const stale = { ...req, body: JSON.stringify({ ...msg, Timestamp: new Date(Date.now() - 3600e3).toISOString() }) };
    expect(validateWebhookSignature(stale, 'ses').valid).toBe(false);
  });

  it('webhookHandlers.validateEmailWebhookSignature fails closed with no secret and never returns true blindly', () => {
    expect(validateEmailWebhookSignature({ headers: {}, body: { a: 1 } })).toBe(false);
    expect(validateEmailWebhookSignature({ headers: { 'x-agentmail-signature': 'aa' }, body: {} })).toBe(false);
    expect(autoValidateWebhook({ headers: {}, body: '' }).valid).toBe(false);
  });
});

describe('userId is mandatory in lib entry points', () => {
  it('throws instead of reading another tenant\'s data', async () => {
    await expect(loadDealContext('d1', {} as any)).rejects.toThrow(/userId/);
    await expect((createVideoScript as any)('c1', 't', {})).rejects.toThrow(/userId/);
    await expect((runVoiceAgent as any)('c1', 'sdr', {})).rejects.toThrow(/userId/);
  });
});
