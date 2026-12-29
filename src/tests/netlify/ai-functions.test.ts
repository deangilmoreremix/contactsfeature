// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

type Row = Record<string, unknown> | null;
const tables: Record<string, Row> = {};
const inserted: Array<{ table: string; row: unknown }> = [];

/** Minimal stand-in for the per-request Supabase client (auth + maybeSingle reads + insert). */
const fakeClient = {
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
  from: (table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: tables[table] ?? null, error: null }) }) }),
    insert: async (row: unknown) => {
      inserted.push({ table, row });
      return { error: null };
    },
  }),
};

const authed = (body: unknown) => ({
  httpMethod: 'POST',
  headers: { authorization: 'Bearer token' },
  body: JSON.stringify(body),
});

const openAiReply = (payload: unknown, annotations: unknown[] = []) => ({
  ok: true,
  status: 200,
  json: async () => ({
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(payload), annotations }] },
    ],
  }),
  text: async () => '',
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(() => {
  // BYOK: no platform key. Each request resolves the signed-in user's own (encrypted) key.
  process.env['KEY_ENCRYPTION_SECRET'] = Buffer.alloc(32, 7).toString('base64');
  process.env['SUPABASE_URL'] = 'http://127.0.0.1:1';
  process.env['SUPABASE_ANON_KEY'] = 'anon';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service';
  // Replace the Supabase client module before any function loads it.
  const supaPath = fnPath('_supabaseClient.js');
  require(supaPath);
  require.cache[supaPath]!.exports = { supabase: fakeClient, getUserClient: () => fakeClient };
});

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  tables['user_ai_keys'] = { ciphertext: require(fnPath('_userKey.js')).encryptKey('sk-test-abcdefghijklmnopqrstuvwxyz', 'user-1') };
  inserted.length = 0;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** BYOK email: the signed-in user has connected their own provider account. */
const connectEmail = (provider: 'resend' | 'sendgrid' = 'resend') => {
  const { encryptEmailKey } = require(fnPath('_emailProvider.js'));
  tables['user_email_keys'] = { ciphertext: encryptEmailKey('re_testkey_abcdefghijklmnop', 'user-1') };
  tables['user_email_settings'] = { provider, from_email: 'me@mydomain.example', from_name: 'Me' };
};

const newFunctions = [
  'openai-contact-analysis.js',
  'openai-email-template.js',
  'contact-research.js',
  'send-contact-email.js',
  'playbooks-ai.js',
  'realtime-session.js',
];

describe('new AI functions: authentication', () => {
  it.each(newFunctions)('%s rejects requests without a bearer token', async (file) => {
    const { handler } = require(fnPath(file));
    const res = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    expect(res.statusCode).toBe(401);
  });
});

describe('openai-contact-analysis', () => {
  it('rejects a body without a contact', async () => {
    const { handler } = require(fnPath('openai-contact-analysis.js'));
    const res = await handler(authed({}));
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a normalized analysis and calls GPT-5.2 without sampling params', async () => {
    fetchMock.mockResolvedValue(
      openAiReply({ score: 140, insights: ['a', 7, 'b'], recommendations: ['r'], riskFactors: [], opportunities: ['o'] })
    );
    const { handler } = require(fnPath('openai-contact-analysis.js'));
    const res = await handler(authed({ contact: { name: 'Ada Lovelace', company: 'Analytical' } }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.score).toBe(100); // clamped
    expect(body.insights).toEqual(['a', 'b']); // non-strings dropped
    expect(body.provider).toBe('openai');

    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(sent.model).toBe('gpt-5.2');
    expect(sent.temperature).toBeUndefined();
    expect(sent.max_output_tokens).toBeLessThanOrEqual(4000);
  });

  it('works for demo contacts exactly like any other contact (no mock branch)', async () => {
    fetchMock.mockResolvedValue(openAiReply({ score: 61, insights: [], recommendations: [], riskFactors: [], opportunities: [] }));
    const { handler } = require(fnPath('openai-contact-analysis.js'));
    const res = await handler(authed({ contact: { name: 'Demo Contact', isMockData: true } }));
    expect(res.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns an error (not invented data) when the provider fails, without leaking details', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => 'secret upstream detail', json: async () => ({}) });
    const { handler } = require(fnPath('openai-contact-analysis.js'));
    const res = await handler(authed({ contact: { name: 'Ada' } }));
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret upstream detail');
    expect(JSON.parse(res.body).score).toBeUndefined();
  });
});

describe('openai-email-template', () => {
  it('requires a purpose', async () => {
    const { handler } = require(fnPath('openai-email-template.js'));
    const res = await handler(authed({ contact: { name: 'Ada' } }));
    expect(res.statusCode).toBe(400);
  });

  it('returns subject and body, and errors on an incomplete reply', async () => {
    const { handler } = require(fnPath('openai-email-template.js'));
    fetchMock.mockResolvedValueOnce(openAiReply({ subject: 'Hello', body: 'Hi Ada' }));
    const ok = await handler(authed({ contact: { name: 'Ada' }, purpose: 'intro' }));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ subject: 'Hello', body: 'Hi Ada' });

    fetchMock.mockResolvedValueOnce(openAiReply({ subject: 'Only subject' }));
    const bad = await handler(authed({ contact: { name: 'Ada' }, purpose: 'intro' }));
    expect(bad.statusCode).toBe(502);
  });
});

describe('contact-research', () => {
  it('validates input', async () => {
    const { handler } = require(fnPath('contact-research.js'));
    expect((await handler(authed({}))).statusCode).toBe(400);
    expect((await handler(authed({ email: 'nope' }))).statusCode).toBe(400);
    expect((await handler(authed({ linkedinUrl: 'https://evil.example/x' }))).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses web search and caps confidence when there are no citations', async () => {
    fetchMock.mockResolvedValue(openAiReply({ firstName: 'Ada', lastName: 'Lovelace', confidence: 99 }));
    const { handler } = require(fnPath('contact-research.js'));
    const res = await handler(authed({ email: 'ada@example.com' }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.confidence).toBe(25);
    expect(body.sources).toEqual([]);
    expect(body.email).toBe('ada@example.com');
    expect(body.name).toBe('Ada Lovelace');
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(sent.tools).toEqual([{ type: 'web_search' }]);
    expect(sent.text).toBeUndefined();
  });

  it('returns citations as sources and allows higher confidence when grounded', async () => {
    fetchMock.mockResolvedValue(
      openAiReply({ title: 'CTO', confidence: 80 }, [{ type: 'url_citation', url: 'https://example.com/a', title: 'A' }])
    );
    const { handler } = require(fnPath('contact-research.js'));
    const res = await handler(authed({ firstName: 'Ada', lastName: 'Lovelace', company: 'Analytical' }));
    const body = JSON.parse(res.body);
    expect(body.confidence).toBe(80);
    expect(body.sources).toEqual([{ url: 'https://example.com/a', title: 'A' }]);
  });
});

describe('send-contact-email', () => {
  it('returns 428 email_key_required and sends nothing when the user has not connected email', async () => {
    tables['cf_contacts'] = { id: 'c1', name: 'Ada', email: 'ada@real.example' };
    tables['email_templates'] = { id: 't1', subject: 'Hi', body: 'Hello' };
    const { handler } = require(fnPath('send-contact-email.js'));
    const res = await handler(authed({ contact: { id: 'c1' }, templateId: 't1' }));
    expect(res.statusCode).toBe(428);
    expect(JSON.parse(res.body).code).toBe('email_key_required');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inserted).toEqual([]);
  });

  it('does not read a platform-wide provider key', async () => {
    process.env['RESEND_API_KEY'] = 'platform-key';
    try {
      tables['cf_contacts'] = { id: 'c1', name: 'Ada', email: 'ada@real.example' };
      tables['email_templates'] = { id: 't1', subject: 'Hi', body: 'Hello' };
      const { handler } = require(fnPath('send-contact-email.js'));
      const res = await handler(authed({ contact: { id: 'c1' }, templateId: 't1' }));
      expect(res.statusCode).toBe(428);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      delete process.env['RESEND_API_KEY'];
    }
  });

  it('needs contact.id and templateId', async () => {
    connectEmail();
    const { handler } = require(fnPath('send-contact-email.js'));
    expect((await handler(authed({ contact: {} }))).statusCode).toBe(400);
  });

  it('mails the address stored in the database, not one supplied by the client', async () => {
    connectEmail();
    tables['cf_contacts'] = { id: 'c1', name: 'Ada Lovelace', email: 'ada@real.example', company: 'Analytical' };
    tables['email_templates'] = { id: 't1', subject: 'Hi {{first_name}}', body: 'Hello {{name}} at {{company}}' };
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-1' }), text: async () => '' });

    const { handler } = require(fnPath('send-contact-email.js'));
    const res = await handler(authed({ contact: { id: 'c1', email: 'attacker@evil.example' }, templateId: 't1' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ success: true, provider: 'resend', messageId: 'msg-1' });

    expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe('Bearer re_testkey_abcdefghijklmnop');
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(sent.from).toBe('Me <me@mydomain.example>');
    expect(sent.to).toEqual(['ada@real.example']);
    expect(sent.subject).toBe('Hi Ada');
    expect(sent.text).toBe('Hello Ada Lovelace at Analytical');
    expect(inserted[0]).toMatchObject({ table: 'emails' });
    expect((inserted[0] as { row?: Record<string, unknown> }).row ?? inserted[0]).toMatchObject({ user_id: 'user-1' });
  });

  it('sends through SendGrid when the user connected SendGrid', async () => {
    connectEmail('sendgrid');
    tables['cf_contacts'] = { id: 'c1', name: 'Ada Lovelace', email: 'ada@real.example' };
    tables['email_templates'] = { id: 't1', subject: 'Hi', body: 'Hello' };
    fetchMock.mockResolvedValue({ ok: true, status: 202, headers: new Headers({ 'x-message-id': 'sg-1' }), json: async () => ({}), text: async () => '' });
    const { handler } = require(fnPath('send-contact-email.js'));
    const res = await handler(authed({ contact: { id: 'c1' }, templateId: 't1' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ provider: 'sendgrid', messageId: 'sg-1' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.sendgrid.com/v3/mail/send');
  });

  it('reports a provider rejection without leaking the key', async () => {
    connectEmail();
    tables['cf_contacts'] = { id: 'c1', name: 'Ada', email: 'ada@real.example' };
    tables['email_templates'] = { id: 't1', subject: 'Hi', body: 'Hello' };
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: 'The mydomain.example domain is not verified' }),
      text: async () => '',
    });
    const { handler } = require(fnPath('send-contact-email.js'));
    const res = await handler(authed({ contact: { id: 'c1' }, templateId: 't1' }));
    expect(res.statusCode).toBe(502);
    expect(JSON.parse(res.body).error).toContain('not verified');
    expect(res.body).not.toContain('re_testkey');
  });

  it('flags a rejected API key so the UI asks the user to reconnect', async () => {
    connectEmail();
    tables['cf_contacts'] = { id: 'c1', name: 'Ada', email: 'ada@real.example' };
    tables['email_templates'] = { id: 't1', subject: 'Hi', body: 'Hello' };
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({ message: 'API key is invalid' }), text: async () => '' });
    const { handler } = require(fnPath('send-contact-email.js'));
    const res = await handler(authed({ contact: { id: 'c1' }, templateId: 't1' }));
    expect(JSON.parse(res.body).code).toBe('email_key_rejected');
  });

  it('404s for a contact the caller cannot see', async () => {
    connectEmail();
    const { handler } = require(fnPath('send-contact-email.js'));
    const res = await handler(authed({ contact: { id: 'missing' }, templateId: 't1' }));
    expect(res.statusCode).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('playbooks-ai', () => {
  it('requires a contact or deal id', async () => {
    const { handler } = require(fnPath('playbooks-ai.js'));
    expect((await handler(authed({}))).statusCode).toBe(400);
  });

  it('404s when the contact is not visible to the caller', async () => {
    const { handler } = require(fnPath('playbooks-ai.js'));
    expect((await handler(authed({ contactId: 'nope' }))).statusCode).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the generated playbook', async () => {
    tables['cf_contacts'] = { id: 'c1', name: 'Ada', company: 'Analytical' };
    fetchMock.mockResolvedValue(
      openAiReply({ top_scripts: ['s1'], objections: ['o1'], followups: ['f1'], summary: 'Sum' })
    );
    const { handler } = require(fnPath('playbooks-ai.js'));
    const res = await handler(authed({ contactId: 'c1' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ contactId: 'c1', top_scripts: ['s1'], summary: 'Sum' });
  });
});

describe('email provider', () => {
  it('throws NoProviderError instead of pretending to send', async () => {
    const { sendEmailViaProvider, NoProviderError } = require(fnPath('_emailProvider.js'));
    await expect(sendEmailViaProvider({ to_email: 'a@b.co', subject: 's', body_text: 't' })).rejects.toBeInstanceOf(NoProviderError);
  });

  it('getUserEmail returns the decrypted per-user config and rejects when nothing is saved', async () => {
    const { getUserEmail, NoProviderError } = require(fnPath('_emailProvider.js'));
    await expect(getUserEmail('user-1')).rejects.toBeInstanceOf(NoProviderError);
    connectEmail('sendgrid');
    await expect(getUserEmail('user-1')).resolves.toEqual({
      provider: 'sendgrid',
      apiKey: 're_testkey_abcdefghijklmnop',
      fromEmail: 'me@mydomain.example',
      fromName: 'Me',
    });
  });

  it('an email ciphertext cannot be read as another user\'s or as an OpenAI key', () => {
    const { encryptEmailKey, decryptEmailKey } = require(fnPath('_emailProvider.js'));
    const { decryptKey } = require(fnPath('_userKey.js'));
    const ct = encryptEmailKey('re_secret_key_value_123456', 'user-1');
    expect(decryptEmailKey(ct, 'user-1')).toBe('re_secret_key_value_123456');
    expect(() => decryptEmailKey(ct, 'user-2')).toThrow();
    expect(() => decryptKey(ct, 'user-1')).toThrow();
  });
});

describe('realtime-session', () => {
  it('returns only a short-lived client secret, never the API key', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ value: 'ek_temp', expires_at: 123, session: { type: 'realtime' } }),
      text: async () => '',
    });
    const { handler } = require(fnPath('realtime-session.js'));
    const res = await handler(authed({}));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ clientSecret: 'ek_temp', expiresAt: 123, model: 'gpt-realtime' });
    expect(res.body).not.toContain('test-key');
    // GA endpoint and body shape (the beta /realtime/sessions endpoint returns 403 on current accounts)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/realtime/client_secrets');
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual({ session: { type: 'realtime', model: 'gpt-realtime' } });
  });

  it('errors when the provider returns no token', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}), text: async () => '' });
    const { handler } = require(fnPath('realtime-session.js'));
    expect((await handler(authed({}))).statusCode).toBe(502);
  });
});
