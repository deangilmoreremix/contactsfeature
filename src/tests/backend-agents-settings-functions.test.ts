import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadFunction, makeDb, parse, openAiMessage, USER, OTHER_USER, CONTACT_ID, DEAL_ID, Query } from './backend-agents-settings-helpers';

const fetchMock = vi.fn();
beforeEach(() => {
  process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
  process.env['SUPABASE_URL'] = 'http://localhost';
  delete process.env['RESEND_API_KEY'];
  delete process.env['SENDGRID_API_KEY'];
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const filterOf = (q: Query, col: string) => q.filters.find(([c]) => c === col)?.[1];
const ownedContact = (q: Query) =>
  q.table === 'contacts' ? { data: filterOf(q, 'user_id') === USER.id ? { id: CONTACT_ID, name: 'Ada Lovelace', email: 'ada@example.com', company: 'Analytical', user_id: USER.id } : null } : undefined;

const ALL = [
  'get-agents', 'get-personas', 'save-agent-settings', 'get-agent-logs', 'contact-agent-settings',
  'send-contact-email', 'execute-deal-ai', 'gemini-image-generator', 'product-intelligence',
];

describe('all new functions require authentication', () => {
  for (const name of ALL) {
    it(`${name}: missing header and invalid token -> 401 with no DB or OpenAI access`, async () => {
      const db = makeDb(() => ({ data: null }));
      const noHeader = loadFunction(`${name}.js`, db);
      expect((await noHeader.call({}, {})).statusCode).toBe(401);
      const badToken = loadFunction(`${name}.js`, db, null);
      expect((await badToken.call({ contactId: CONTACT_ID })).statusCode).toBe(401);
      expect(db.queries).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }

  it('answers CORS preflight and rejects GET', async () => {
    const { handler } = loadFunction('get-agents.js', makeDb(() => ({})));
    expect((await handler({ httpMethod: 'OPTIONS', headers: {} })).statusCode).toBe(200);
    expect((await handler({ httpMethod: 'GET', headers: {} })).statusCode).toBe(405);
  });
});

describe('get-personas / get-agents', () => {
  it('returns 30 personas without system prompts by default', async () => {
    const res = await loadFunction('get-personas.js', makeDb(() => ({}))).call({});
    const { personas } = parse(res);
    expect(personas).toHaveLength(30);
    expect(personas[0]).toMatchObject({ id: 'cold_saas_founder', name: expect.any(String) });
    expect(personas[0].systemPrompt).toBeUndefined();
  });

  it('merges built-in, agent_metadata and enabled outbound agents, deduplicated', async () => {
    const db = makeDb((q) => {
      if (q.table === 'agent_metadata') return { data: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Custom', description: 'd' }, { id: 'x', name: 'ai-sdr-agent' }] };
      if (q.table === 'outbound_agents') return { data: [{ key: 'out1', name: 'Out One', enabled: true }, { key: 'out2', name: 'Off', enabled: false }] };
      return {};
    });
    const { agents, warnings } = parse(await loadFunction('get-agents.js', db).call({}));
    const ids = agents.map((a: any) => a.id);
    expect(ids).toContain('ai-sdr-agent');
    expect(ids).toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(ids).toContain('out1');
    expect(ids).not.toContain('out2');
    expect(ids.filter((i: string) => i === 'ai-sdr-agent')).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('reports a missing catalog table as a warning but fails on real DB errors', async () => {
    const missing = makeDb((q) => (q.table === 'outbound_agents' ? { error: { message: 'no table', code: '42P01' } } : { data: [] }));
    const ok = parse(await loadFunction('get-agents.js', missing).call({}));
    expect(ok.warnings[0]).toMatch(/outbound_agents/);
    const broken = makeDb(() => ({ error: { message: 'boom' } }));
    const res = await loadFunction('get-agents.js', broken).call({});
    expect(res.statusCode).toBe(500);
    expect(parse(res).error).not.toMatch(/boom/);
    expect(parse(res).correlationId).toBeTruthy();
  });
});

describe('save-agent-settings', () => {
  const valid = {
    autopilotEnabled: true, selectedAgent: 'ai-sdr-agent', selectedPersona: 'cold_saas_founder', sequenceLength: '30',
    channels: { email: true, sms: false, voice: false, linkedin: true }, skills: { negotiation: true },
    inbox: 'me@example.com', quietHours: { start: '20:00', end: '08:00' },
  };

  it.each([
    [{ ...valid, selectedPersona: 'nope' }, /Unknown persona/],
    [{ ...valid, inbox: 'not-an-email' }, /valid email/],
    [{ ...valid, sequenceLength: '0' }, /sequenceLength/],
    [{ ...valid, quietHours: { start: '25:00', end: '08:00' } }, /quietHours/],
    [{ ...valid, contactId: 'abc' }, /contactId/],
  ])('rejects invalid input with 400 and writes nothing', async (body, message) => {
    const db = makeDb(() => ({ data: null }));
    const res = await loadFunction('save-agent-settings.js', db).call(body);
    expect(res.statusCode).toBe(400);
    expect(parse(res).error).toMatch(message);
    expect(db.queries.filter((q) => q.op !== 'select')).toHaveLength(0);
  });

  it('rejects an unknown agent', async () => {
    const db = makeDb(() => ({ data: null }));
    const res = await loadFunction('save-agent-settings.js', db).call({ ...valid, selectedAgent: 'not-an-agent' });
    expect(res.statusCode).toBe(400);
  });

  it('refuses a contact owned by someone else (404) and saves nothing', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: null });
    const res = await loadFunction('save-agent-settings.js', db, { id: OTHER_USER }).call({ ...valid, contactId: CONTACT_ID });
    expect(res.statusCode).toBe(404);
    expect(db.queries.filter((q) => q.op !== 'select')).toHaveLength(0);
  });

  it('persists per-user settings (merged with existing keys) and the contact row', async () => {
    const db = makeDb((q) => {
      if (q.table === 'user_ai_settings' && q.op === 'select') return { data: { settings: { ai_settings: { model: 'x' } } } };
      return ownedContact(q) ?? { data: null };
    });
    const res = await loadFunction('save-agent-settings.js', db).call({ ...valid, contactId: CONTACT_ID });
    expect(res.statusCode).toBe(200);
    expect(parse(res)).toMatchObject({ success: true, scope: 'user+contact' });
    const upsert = db.queries.find((q) => q.op === 'upsert')!;
    expect(upsert.payload.user_id).toBe(USER.id);
    expect(upsert.payload.settings.ai_settings).toEqual({ model: 'x' });
    expect(upsert.payload.settings.agent_control).toMatchObject({ selectedPersona: 'cold_saas_founder', sequenceLength: 30, autopilotEnabled: true });
    const insert = db.queries.find((q) => q.table === 'contact_agent_settings' && q.op === 'insert')!;
    expect(insert.payload).toMatchObject({ contact_id: CONTACT_ID, user_id: USER.id, persona_id: 'cold_saas_founder', agent_id: 'ai-sdr-agent', autopilot_enabled: true });
  });

  it('load returns the stored agent_control block', async () => {
    const db = makeDb(() => ({ data: { settings: { agent_control: { inbox: 'a@b.co' } } } }));
    const res = await loadFunction('save-agent-settings.js', db).call({ action: 'load' });
    expect(parse(res).settings).toEqual({ inbox: 'a@b.co' });
    expect(filterOf(db.queries[0], 'user_id')).toBe(USER.id);
  });

  it('surfaces a database failure instead of reporting success', async () => {
    const db = makeDb((q) => (q.op === 'upsert' ? { error: { message: 'column "settings" does not exist' } } : { data: null }));
    const res = await loadFunction('save-agent-settings.js', db).call(valid);
    expect(res.statusCode).toBe(500);
    expect(parse(res).error).toMatch(/settings/);
  });
});

describe('get-agent-logs', () => {
  it('only reads the caller\'s rows, merges logs and runs newest first and caps the limit', async () => {
    const db = makeDb((q) => {
      if (q.table === 'agent_logs') return { data: [{ id: 'l1', message: 'sent', level: 'info', agent_type: 'sdr', created_at: '2026-01-02T00:00:00Z' }] };
      return { data: [{ id: 'r1', agent_id: 'ai-sdr-agent', status: 'failed', error_message: 'oops', created_at: '2026-01-03T00:00:00Z' }] };
    });
    const res = await loadFunction('get-agent-logs.js', db).call({ contactId: CONTACT_ID, limit: 9999 });
    const { logs } = parse(res);
    expect(logs.map((l: any) => l.id)).toEqual(['r1', 'l1']);
    expect(logs[0]).toMatchObject({ level: 'error', source: 'agent_runs' });
    for (const q of db.queries) {
      expect(filterOf(q, 'user_id')).toBe(USER.id);
      expect(filterOf(q, 'contact_id')).toBe(CONTACT_ID);
    }
  });

  it('rejects a malformed contactId', async () => {
    const res = await loadFunction('get-agent-logs.js', makeDb(() => ({}))).call({ contactId: 'x' });
    expect(res.statusCode).toBe(400);
  });
});

describe('contact-agent-settings', () => {
  it('validates ids and personas', async () => {
    const db = makeDb(() => ({ data: null }));
    expect((await loadFunction('contact-agent-settings.js', db).call({ contactId: 'nope' })).statusCode).toBe(400);
    const bad = makeDb((q) => ownedContact(q) ?? { data: null });
    expect((await loadFunction('contact-agent-settings.js', bad).call({ contactId: CONTACT_ID, personaId: 'nope' })).statusCode).toBe(400);
    expect((await loadFunction('contact-agent-settings.js', bad).call({ contactId: CONTACT_ID, personaId: 'churn_winback', followupMode: '9-step' })).statusCode).toBe(400);
  });

  it('404s for another user\'s contact on get and save, with no writes', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: null });
    const f = loadFunction('contact-agent-settings.js', db, { id: OTHER_USER });
    expect((await f.call({ action: 'get', contactId: CONTACT_ID })).statusCode).toBe(404);
    expect((await f.call({ action: 'save', contactId: CONTACT_ID, personaId: 'churn_winback' })).statusCode).toBe(404);
    expect(db.queries.every((q) => q.table === 'contacts' && q.op === 'select')).toBe(true);
  });

  it('get returns null settings when none exist', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: null });
    const res = await loadFunction('contact-agent-settings.js', db).call({ action: 'get', contactId: CONTACT_ID });
    expect(parse(res)).toEqual({ settings: null });
  });

  it('save inserts a new row stamped with the user, then updates the existing one', async () => {
    let existing: any = null;
    const db = makeDb((q) => {
      const c = ownedContact(q);
      if (c) return c;
      if (q.op === 'insert') return { data: { id: 's1', ...q.payload } };
      if (q.op === 'update') return { data: { id: 's1', ...q.payload } };
      return { data: existing };
    });
    const f = loadFunction('contact-agent-settings.js', db);
    const created = parse(await f.call({ contactId: CONTACT_ID, personaId: 'churn_winback', followupMode: '2-step', isEnabled: true }));
    expect(created.settings).toMatchObject({ persona_id: 'churn_winback', followup_mode: '2-step', is_enabled: true });
    const insert = db.queries.find((q) => q.op === 'insert')!;
    expect(insert.payload).toMatchObject({ contact_id: CONTACT_ID, user_id: USER.id });
    existing = { id: 's1' };
    await f.call({ contactId: CONTACT_ID, personaId: 'vip_concierge' });
    const update = db.queries.find((q) => q.op === 'update')!;
    expect(filterOf(update, 'id')).toBe('s1');
    expect(update.payload).toMatchObject({ persona_id: 'vip_concierge', followup_mode: 'manual', is_enabled: false });
  });
});

describe('send-contact-email', () => {
  const base = { contactId: CONTACT_ID, subject: 'Hello {{firstName}}', body: 'Hi {{firstName}} at {{company}}\nBye' };

  it('rejects a recipient that is not the contact\'s own email', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: null });
    const res = await loadFunction('send-contact-email.js', db).call({ ...base, to: 'evil@example.com' });
    expect(res.statusCode).toBe(400);
    expect(db.queries.some((q) => q.table === 'emails')).toBe(false);
  });

  it('404s for another user\'s contact', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: null });
    expect((await loadFunction('send-contact-email.js', db, { id: OTHER_USER }).call(base)).statusCode).toBe(404);
  });

  it('stores a draft by default and never claims it was sent', async () => {
    const db = makeDb((q) => ownedContact(q) ?? (q.table === 'emails' ? { data: { id: 'e1' } } : { data: null }));
    const out = parse(await loadFunction('send-contact-email.js', db).call({ ...base, to: 'ADA@example.com' }));
    expect(out).toMatchObject({ success: true, emailId: 'e1', status: 'draft', sent: false });
    const row = db.queries.find((q) => q.table === 'emails')!.payload;
    expect(row).toMatchObject({ contact_id: CONTACT_ID, user_id: USER.id, to_email: 'ada@example.com', status: 'draft', subject: 'Hello Ada', is_inbound: false });
    expect(row.body_text).toContain('Ada at Analytical');
    expect(row.body_html).toContain('<br>');
  });

  it('queued without a provider is honest about it', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: { id: 'e2' } });
    const out = parse(await loadFunction('send-contact-email.js', db).call({ ...base, status: 'queued' }));
    expect(out).toMatchObject({ status: 'queued', sent: false, providerConfigured: false });
    expect(out.message).toMatch(/no email provider/i);
    process.env['RESEND_API_KEY'] = 'k';
    const out2 = parse(await loadFunction('send-contact-email.js', db).call({ ...base, status: 'queued' }));
    expect(out2.providerConfigured).toBe(true);
    expect(out2.sent).toBe(false);
  });

  it('refuses to store an email with unresolved template variables', async () => {
    const db = makeDb((q) => ownedContact(q) ?? { data: null });
    const res = await loadFunction('send-contact-email.js', db).call({ ...base, body: 'Hi {{nickname}}' });
    expect(res.statusCode).toBe(422);
  });

  it('demo requests touch nothing', async () => {
    const db = makeDb(() => ({ data: null }));
    const out = parse(await loadFunction('send-contact-email.js', db).call({ contactId: 'demo-1', contact: { dataSource: 'mock' } }));
    expect(out).toMatchObject({ demo: true, sent: false, status: 'demo' });
    expect(db.queries).toHaveLength(0);
  });
});

describe('execute-deal-ai', () => {
  it('404s without calling OpenAI when the deal is not the caller\'s', async () => {
    const db = makeDb((q) => ({ data: filterOf(q, 'user_id') === OTHER_USER ? { id: DEAL_ID } : null }));
    const res = await loadFunction('execute-deal-ai.js', db).call({ task: 'deal_analyze', dealId: DEAL_ID });
    expect(res.statusCode).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is grounded in the stored deal row and follows the Responses API rules', async () => {
    const db = makeDb((q) => (q.table === 'deals' && filterOf(q, 'user_id') === USER.id ? { data: { id: DEAL_ID, title: 'Big deal', value: 5000 } } : { data: null }));
    fetchMock.mockResolvedValueOnce(openAiMessage('Analysis text'));
    const res = await loadFunction('execute-deal-ai.js', db).call({ task: 'deal_analyze', dealId: DEAL_ID, options: { goal: 'close' } });
    expect(parse(res)).toMatchObject({ result: 'Analysis text', model: 'test-model' });
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    expect(sent.input).toContain('Big deal');
    expect(sent).not.toHaveProperty('temperature');
    expect(sent).not.toHaveProperty('max_tokens');
    expect(sent.max_output_tokens).toBeGreaterThan(0);
  });

  it('requires a deal or contact id and a valid task', async () => {
    const f = loadFunction('execute-deal-ai.js', makeDb(() => ({ data: null })));
    expect((await f.call({ task: 'deal_analyze' })).statusCode).toBe(400);
    expect((await f.call({ task: 'Bad Task!', dealId: DEAL_ID })).statusCode).toBe(400);
  });

  it('demo output is flagged and makes no external calls', async () => {
    const db = makeDb(() => ({ data: null }));
    const out = parse(await loadFunction('execute-deal-ai.js', db).call({ task: 'sdr_cold_email', dealId: 'demo-deal', demo: true }));
    expect(out).toMatchObject({ demo: true, model: 'demo' });
    expect(out.result).toMatch(/^\[Demo\]/);
    expect(db.queries).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces upstream OpenAI errors', async () => {
    const db = makeDb(() => ({ data: { id: DEAL_ID } }));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ error: { message: 'rate limited' } }) });
    const res = await loadFunction('execute-deal-ai.js', db).call({ task: 'deal_analyze', dealId: DEAL_ID });
    expect(res.statusCode).toBe(429);
    expect(parse(res).error).not.toBe('rate limited'); // upstream text is never echoed
  });
});

describe('gemini-image-generator', () => {
  it('validates input', async () => {
    const f = loadFunction('gemini-image-generator.js', makeDb(() => ({ data: null })));
    expect((await f.call({})).statusCode).toBe(400);
    expect((await f.call({ prompt: 'x', variants: 9 })).statusCode).toBe(400);
    expect((await f.call({ prompt: 'x', aspect_ratio: '5:7' })).statusCode).toBe(400);
  });

  it('404s when the linked deal is not the caller\'s and generates nothing', async () => {
    const db = makeDb(() => ({ data: null }));
    const res = await loadFunction('gemini-image-generator.js', db).call({ prompt: 'a chart', deal_id: DEAL_ID });
    expect(res.statusCode).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates through the Responses image_generation tool, stores and records the image', async () => {
    const db = makeDb((q) => (q.op === 'insert' ? { data: { id: 'img1', ...q.payload } } : { data: null }));
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'completed', model: 'img-model', output: [{ type: 'image_generation_call', result: Buffer.from('png-bytes').toString('base64') }] }) });
    const out = parse(await loadFunction('gemini-image-generator.js', db).call({ prompt: 'a chart', aspect_ratio: '16:9', agent_id: 'ae' }));
    expect(out.success).toBe(true);
    expect(out.images).toHaveLength(1);
    // The bucket is private: a 1-hour signed URL is returned and the storage path is stored.
    expect(out.images[0].url).toMatch(/^https:\/\/cdn\.test\/signed\/1111/);
    expect(out.images[0].storage_path).toMatch(/^1111/);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.tools[0]).toMatchObject({ type: 'image_generation', size: '1536x1024' });
    expect(sent).not.toHaveProperty('temperature');
    expect(db.storageMock.upload).toHaveBeenCalledTimes(1);
    expect(db.queries.find((q) => q.op === 'insert')!.payload.user_id).toBe(USER.id);
  });

  it('sends validated reference images as input_image items', async () => {
    const db = makeDb((q) => (q.op === 'insert' ? { data: { id: 'img1', ...q.payload } } : { data: null }));
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'completed', model: 'm', output: [{ type: 'image_generation_call', result: Buffer.from('png').toString('base64') }] }) });
    const seed = 'data:image/png;base64,iVBORw0KGgo=';
    const out = parse(await loadFunction('gemini-image-generator.js', db).call({ prompt: 'restyle this', seeds: [seed] }));
    expect(out.success).toBe(true);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.input[0].content[0]).toEqual({ type: 'input_text', text: 'restyle this' });
    expect(sent.input[0].content[1]).toEqual({ type: 'input_image', image_url: seed });
  });

  it('rejects bad reference images before any OpenAI call', async () => {
    const f = loadFunction('gemini-image-generator.js', makeDb(() => ({ data: null })));
    for (const seeds of ['nope', ['https://evil.example/x.png'], ['data:text/html;base64,AAAA'], Array(4).fill('data:image/png;base64,AAAA')]) {
      expect((await f.call({ prompt: 'x', seeds })).statusCode).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('errors honestly when the model returns no image', async () => {
    const db = makeDb(() => ({ data: null }));
    fetchMock.mockResolvedValueOnce(openAiMessage('I cannot do that'));
    const res = await loadFunction('gemini-image-generator.js', db).call({ prompt: 'x' });
    expect(res.statusCode).toBe(502);
    expect(db.storageMock.upload).not.toHaveBeenCalled();
  });

  it('demo returns no images and makes no calls', async () => {
    const db = makeDb(() => ({ data: null }));
    const out = parse(await loadFunction('gemini-image-generator.js', db).call({ prompt: 'x', demo: true }));
    expect(out).toMatchObject({ success: true, demo: true, images: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('product-intelligence', () => {
  const analysis = {
    company: { name: 'Acme', industry: 'SaaS', size: '50', founded: 2015, location: 'Berlin', description: 'Makes things', website: '' },
    product: { name: 'Widget', category: 'Tools', features: ['a'], targetMarket: 'SMB', competitiveAdvantages: [], useCases: [], pricing: { model: 'subscription', min: 10, max: 50, currency: 'USD', examples: ['$10/mo'] } },
    contacts: [{ name: 'Bob', title: 'CEO', email: '', phone: '', linkedin: '', confidence: 80, role: 'decision-maker' }],
    market: { size: '', growth: '', competitors: [], trends: [], opportunities: [], threats: [] },
    financial: { revenue: '$1M', funding: '', valuation: '', profitability: '' },
    confidence: 70, sourceSnippet: 'Acme builds Widget',
  };
  const b64 = (bytes: number[] | string) => Buffer.from(typeof bytes === 'string' ? bytes : Buffer.from(bytes)).toString('base64');
  const pdf = b64('%PDF-1.4 hello');
  const sentContent = () => JSON.parse(fetchMock.mock.calls[0][1].body).input[0].content;

  it('analyzes a PDF through input_file and returns the AnalysisResults shape', async () => {
    fetchMock.mockResolvedValueOnce(openAiMessage(JSON.stringify(analysis)));
    const res = await loadFunction('product-intelligence.js', makeDb(() => ({}))).call({ fileName: 'deck.pdf', mimeType: 'application/pdf', data: pdf, context: 'Q3' });
    const out = parse(res);
    expect(out.company).toMatchObject({ name: 'Acme', founded: 2015, socialProfiles: {} });
    expect(out.company.website).toBeUndefined();
    expect(out.product.pricing).toEqual({ model: 'subscription', ranges: { min: 10, max: 50, currency: 'USD' }, examples: ['$10/mo'] });
    expect(out.contacts[0]).toMatchObject({ name: 'Bob', role: 'decision-maker' });
    expect(out.contacts[0].email).toBeUndefined();
    expect(out.financial).toEqual({ revenue: '$1M' });
    expect(out.sources[0]).toMatchObject({ type: 'document', title: 'deck.pdf' });
    expect(out.analysisId).toMatch(/^analysis_/);
    const content = sentContent();
    expect(content[1]).toMatchObject({ type: 'input_file', filename: 'deck.pdf' });
    expect(content[1].file_data).toBe(`data:application/pdf;base64,${pdf}`);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text.format.type).toBe('json_schema');
    expect(body).not.toHaveProperty('temperature');
  });

  it('sends images as input_image and text as input_text', async () => {
    fetchMock.mockResolvedValue(openAiMessage(JSON.stringify(analysis)));
    const f = loadFunction('product-intelligence.js', makeDb(() => ({})));
    const png = b64([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    expect((await f.call({ fileName: 'shot.png', mimeType: 'image/png', data: png })).statusCode).toBe(200);
    expect(sentContent()[1]).toMatchObject({ type: 'input_image', image_url: `data:image/png;base64,${png}` });
    fetchMock.mockClear();
    expect((await f.call({ fileName: 'notes.txt', mimeType: 'text/plain', data: b64('Acme sells widgets') })).statusCode).toBe(200);
    expect(sentContent()[1]).toMatchObject({ type: 'input_text' });
    expect(sentContent()[1].text).toContain('Acme sells widgets');
  });

  it('rejects Word/Excel (415), oversized (413), bad base64 / fake PDFs (400) without calling OpenAI', async () => {
    const f = loadFunction('product-intelligence.js', makeDb(() => ({})));
    expect((await f.call({ fileName: 'a.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: b64('x') })).statusCode).toBe(415);
    expect((await f.call({ fileName: 'big.pdf', mimeType: 'application/pdf', data: 'A'.repeat(6 * 1024 * 1024) })).statusCode).toBe(413);
    expect((await f.call({ fileName: 'a.pdf', mimeType: 'application/pdf', data: 'data:application/pdf;base64,AAAA' })).statusCode).toBe(400);
    expect((await f.call({ fileName: 'a.pdf', mimeType: 'application/pdf', data: b64('not a pdf') })).statusCode).toBe(400);
    expect((await f.call({ fileName: 'a.pdf', mimeType: 'application/pdf' })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('demo output is flagged and makes no OpenAI call', async () => {
    const out = parse(await loadFunction('product-intelligence.js', makeDb(() => ({}))).call({ demo: true, fileName: 'x.pdf' }));
    expect(out.demo).toBe(true);
    expect(out.analysisId).toMatch(/^demo_/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces OpenAI failures', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: { message: 'bad file' } }) });
    const res = await loadFunction('product-intelligence.js', makeDb(() => ({}))).call({ fileName: 'a.pdf', mimeType: 'application/pdf', data: pdf });
    expect(res.statusCode).toBe(400);
    expect(parse(res).error).not.toBe('bad file'); // upstream text is never echoed
  });
});
