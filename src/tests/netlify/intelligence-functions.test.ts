// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';
const OPP_ID = '22222222-2222-4222-8222-222222222222';
const WF_ID = '33333333-3333-4333-8333-333333333333';

type Row = Record<string, unknown>;
const store: Record<string, Row[]> = {};
const inserted: Array<{ table: string; row: Row }> = [];
const updates: Array<{ table: string; patch: Row }> = [];

/** Per-request Supabase stand-in: auth, insert().select().maybeSingle(), select().eq().maybeSingle(), update().eq().eq().select(). */
const fakeClient = {
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
  from: (table: string) => ({
    insert: (row: Row) => ({
      select: () => ({
        maybeSingle: async () => {
          const saved = { id: 'new-id', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...row };
          inserted.push({ table, row });
          return { data: saved, error: null };
        },
      }),
    }),
    select: () => ({
      eq: (_col: string, val: unknown) => ({
        maybeSingle: async () => ({ data: (store[table] || []).find((r) => r['id'] === val) ?? null, error: null }),
      }),
    }),
    update: (patch: Row) => ({
      eq: () => ({
        eq: () => ({
          select: async () => {
            updates.push({ table, patch });
            return { data: [{ id: 'x' }], error: null };
          },
        }),
      }),
    }),
  }),
};

const authed = (body: unknown) => ({
  httpMethod: 'POST',
  headers: { authorization: 'Bearer token' },
  body: JSON.stringify(body),
});

const openAiReply = (payload: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(payload), annotations: [] }] }],
  }),
  text: async () => '',
});
const openAiCited = (payload: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify(payload),
            annotations: [{ type: 'url_citation', url: 'https://acme.example/pricing', title: 'Acme pricing' }],
          },
        ],
      },
    ],
  }),
  text: async () => '',
});
const providerFailure = { ok: false, status: 500, text: async () => 'secret upstream detail', json: async () => ({}) };

const analysis = {
  company: { name: 'Acme', industry: 'Software' },
  product: { name: 'Widget', pricing: { model: 'subscription', ranges: { min: 10, max: 99, currency: 'USD' }, examples: [] } },
  market: { competitors: [] },
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(() => {
  // BYOK: no platform key. Each request resolves the signed-in user's own (encrypted) key.
  process.env['KEY_ENCRYPTION_SECRET'] = Buffer.alloc(32, 7).toString('base64');
  process.env['SUPABASE_URL'] = 'http://127.0.0.1:1';
  process.env['SUPABASE_ANON_KEY'] = 'anon';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service';
  const supaPath = fnPath('_supabaseClient.js');
  require(supaPath);
  // Service-role stand-in: serves the encrypted BYOK key row, delegates everything else.
  const ciphertext = require(fnPath('_userKey.js')).encryptKey('sk-test-abcdefghijklmnopqrstuvwxyz', 'user-1');
  const base = fakeClient as unknown as { from?: (t: string) => unknown };
  const serviceClient = {
    ...fakeClient,
    from: (table: string) => {
      if (table === 'user_ai_keys' || table === 'user_ai_settings') {
        const data = table === 'user_ai_keys' ? { ciphertext } : null;
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }) };
      }
      return base.from ? base.from(table) : {};
    },
  };
  require.cache[supaPath]!.exports = { supabase: serviceClient, getUserClient: () => fakeClient };
});

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  inserted.length = 0;
  updates.length = 0;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const files = ['product-intelligence.js', 'content-generation.js', 'crm-integration.js'];

describe('intelligence functions: authentication', () => {
  it.each(files)('%s rejects requests without a bearer token', async (file) => {
    const { handler } = require(fnPath(file));
    const res = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    expect(res.statusCode).toBe(401);
  });
});

describe('product-intelligence', () => {
  const load = () => require(fnPath('product-intelligence.js')).handler;

  it('validates input', async () => {
    const handler = load();
    expect((await handler(authed({ action: 'nope' }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'analyze-web' }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'analyze-web', urls: ['ftp://x.example'] }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'analyze-web', urls: ['javascript:alert(1)'] }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'analyze-document', fileName: 'a.txt', text: '  ' }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'status', analysisId: 'x' }))).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('analyzes web content with web_search and returns citations as sources', async () => {
    fetchMock.mockResolvedValue(
      openAiCited({ company: { name: 'Acme', industry: 'Software' }, product: { name: 'Widget' }, confidence: 99 })
    );
    const res = await load()(authed({ action: 'analyze-web', urls: ['https://acme.example'], context: 'Acme' }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.company.name).toBe('Acme');
    expect(body.sources).toHaveLength(1);
    expect(body.sources[0]).toMatchObject({ type: 'web', url: 'https://acme.example/pricing' });
    expect(body.confidence).toBe(95);
    // Unfound fields stay empty rather than guessed.
    expect(body.contacts).toEqual([]);
    expect(body.financial).toEqual({});
    expect(body.product.pricing.ranges).toEqual({ min: 0, max: 0, currency: 'USD' });
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(sent.tools).toEqual([{ type: 'web_search' }]);
    expect(sent.text).toBeUndefined();
    // The server never fetches the user-supplied URL itself.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.openai.com/v1/responses');
  });

  it('caps confidence when nothing was cited', async () => {
    fetchMock.mockResolvedValue(openAiReply({ company: { name: 'Acme' }, confidence: 99 }));
    const res = await load()(authed({ action: 'analyze-web', urls: ['https://acme.example'] }));
    expect(JSON.parse(res.body).confidence).toBe(25);
  });

  it('analyzes a document', async () => {
    fetchMock.mockResolvedValue(openAiReply({ company: { name: 'Acme' }, confidence: 70 }));
    const res = await load()(authed({ action: 'analyze-document', fileName: 'deck.md', text: 'Acme sells widgets.' }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.sources[0]).toMatchObject({ type: 'document', title: 'deck.md' });
    expect(body.confidence).toBe(70);
  });

  it('returns an error with no fabricated body when the provider fails', async () => {
    fetchMock.mockResolvedValue(providerFailure);
    const res = await load()(authed({ action: 'analyze-web', urls: ['https://acme.example'] }));
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret upstream detail');
    const body = JSON.parse(res.body);
    expect(Object.keys(body)).toEqual(['error']);
  });
});

describe('content-generation', () => {
  const load = () => require(fnPath('content-generation.js')).handler;

  it('validates input', async () => {
    const handler = load();
    expect((await handler(authed({ action: 'generate-emails' }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'generate-emails', analysis: {} }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'bogus', analysis }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'optimize-communication', analysis }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'analyze-deal-health', analysis }))).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates emails and grounds the prompt in the analysis', async () => {
    fetchMock.mockResolvedValue(
      openAiReply({ emails: [{ subject: 'Hi', body: 'Hello {{firstName}}', template: 'introduction', priority: 'urgent' }, { subject: '', body: 'x' }] })
    );
    const res = await load()(authed({ action: 'generate-emails', analysis, context: { contactName: 'Ada' } }));
    expect(res.statusCode).toBe(200);
    const { emails } = JSON.parse(res.body);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ subject: 'Hi', priority: 'urgent', template: 'introduction' });
    expect(typeof emails[0].id).toBe('string');
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(sent.input).toContain('Acme');
    expect(sent.input).toContain('Ada');
    expect(sent.instructions).toMatch(/Do not invent/);
  });

  it('returns each section under the key the service unwraps', async () => {
    const handler = load();
    fetchMock.mockResolvedValueOnce(openAiReply({ callScripts: [{ name: 'Intro', purpose: 'p', duration: 10, steps: ['a'], talkingPoints: ['t'], objectionHandling: { price: 'r' }, successMetrics: ['m'] }] }));
    expect(JSON.parse((await handler(authed({ action: 'generate-call-scripts', analysis }))).body).callScripts[0].name).toBe('Intro');
    fetchMock.mockResolvedValueOnce(openAiReply({ smsMessages: [{ message: 'Hi', purpose: 'follow-up' }] }));
    expect(JSON.parse((await handler(authed({ action: 'generate-sms', analysis }))).body).smsMessages[0].message).toBe('Hi');
    fetchMock.mockResolvedValueOnce(openAiReply({ discoveryQuestions: { discovery: ['Why?'] } }));
    expect(JSON.parse((await handler(authed({ action: 'generate-questions', analysis }))).body).discoveryQuestions.discovery).toEqual(['Why?']);
    fetchMock.mockResolvedValueOnce(openAiReply({ salesPlaybook: { name: 'PB', phases: [{ name: 'One', duration: 5, activities: [{ type: 'call', description: 'Call', timing: 'day 1', owner: 'rep' }], successCriteria: [] }] } }));
    const pb = JSON.parse((await handler(authed({ action: 'generate-playbook', analysis }))).body).salesPlaybook;
    expect(pb).toMatchObject({ estimatedDuration: 5, successRate: 0, targetDealSize: 99 });
    fetchMock.mockResolvedValueOnce(openAiReply({ communicationOptimization: { optimizedContent: 'Better', improvements: ['i'], score: 70, suggestions: [] } }));
    const opt = JSON.parse((await handler(authed({ action: 'optimize-communication', analysis, content: 'Original' }))).body).communicationOptimization;
    expect(opt).toMatchObject({ originalContent: 'Original', optimizedContent: 'Better', score: 70 });
    fetchMock.mockResolvedValueOnce(openAiReply({ dealHealthAnalysis: { overallScore: 55, riskLevel: 'medium', recommendations: ['r'], nextSteps: [], warningSigns: [], positiveIndicators: [] } }));
    const dh = JSON.parse((await handler(authed({ action: 'analyze-deal-health', analysis, dealContext: { stage: 'proposal' } }))).body).dealHealthAnalysis;
    expect(dh).toMatchObject({ overallScore: 55, riskLevel: 'medium' });
  });

  it('rejects an incomplete model reply instead of padding it', async () => {
    fetchMock.mockResolvedValue(openAiReply({ dealHealthAnalysis: { overallScore: 55, riskLevel: 'bogus' } }));
    const res = await load()(authed({ action: 'analyze-deal-health', analysis, dealContext: { stage: 'x' } }));
    expect(res.statusCode).toBe(502);
  });

  it('generate-all returns every section', async () => {
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      const input: string = JSON.parse(init.body).input;
      if (input.includes('CONTENT TO IMPROVE')) return openAiReply({ communicationOptimization: { optimizedContent: 'Better', improvements: [], score: 60, suggestions: [] } });
      if (input.includes('Write 3 emails')) return openAiReply({ emails: [{ subject: 'S', body: 'B' }] });
      if (input.includes('call scripts')) return openAiReply({ callScripts: [{ name: 'N', steps: ['s'] }] });
      if (input.includes('SMS')) return openAiReply({ smsMessages: [{ message: 'm' }] });
      if (input.includes('discovery questions')) return openAiReply({ discoveryQuestions: { budget: ['q'] } });
      if (input.includes('playbook')) return openAiReply({ salesPlaybook: { name: 'P', phases: [{ name: 'Ph' }] } });
      return openAiReply({ dealHealthAnalysis: { overallScore: 40, riskLevel: 'high', recommendations: [], nextSteps: [], warningSigns: [], positiveIndicators: [] } });
    });
    const res = await load()(authed({ action: 'generate-all', analysis }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(Object.keys(body).sort()).toEqual(['callScripts', 'communicationOptimization', 'dealHealthAnalysis', 'discoveryQuestions', 'emails', 'salesPlaybook', 'smsMessages']);
    expect(body.communicationOptimization.originalContent).toBe('B');
  });

  it('generate-all fails as a whole if any section fails, without upstream detail', async () => {
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      const input: string = JSON.parse(init.body).input;
      if (input.includes('SMS')) return providerFailure;
      return openAiReply({ emails: [{ subject: 'S', body: 'B' }] });
    });
    const res = await load()(authed({ action: 'generate-all', analysis }));
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret upstream detail');
    expect(Object.keys(JSON.parse(res.body))).toEqual(['error']);
  });

  it('returns an error with no fabricated body when the provider fails', async () => {
    fetchMock.mockResolvedValue(providerFailure);
    const res = await load()(authed({ action: 'generate-emails', analysis }));
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret upstream detail');
    expect(JSON.parse(res.body).emails).toBeUndefined();
  });
});

describe('crm-integration', () => {
  const load = () => require(fnPath('crm-integration.js')).handler;

  it('validate-connection returns 501 and never succeeds', async () => {
    const res = await load()(authed({ action: 'validate-connection', crmType: 'HubSpot', config: {} }));
    expect(res.statusCode).toBe(501);
    expect(JSON.parse(res.body)).toEqual({ error: 'CRM connection validation is not supported' });
  });

  it('validates input', async () => {
    const handler = load();
    expect((await handler(authed({ action: 'nope' }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'create-product', product: {} }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'create-opportunity', opportunity: { productId: 'not-a-uuid', value: 1, probability: 0.5, stage: 's' } }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'create-opportunity', opportunity: { productId: PRODUCT_ID, value: 1, probability: 5, stage: 's' } }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'create-workflow', workflow: { opportunityId: OPP_ID, steps: [{ id: 'a', type: 'fax' }] } }))).statusCode).toBe(400);
    expect((await handler(authed({ action: 'get-workflow', workflowId: 'x' }))).statusCode).toBe(400);
    expect(inserted).toEqual([]);
  });

  it('creates a product owned by the authenticated user', async () => {
    const res = await load()(authed({ action: 'create-product', product: { name: 'Widget', features: ['a'], user_id: 'attacker' } }));
    expect(res.statusCode).toBe(200);
    expect(inserted[0]).toMatchObject({ table: 'crm_products', row: { user_id: 'user-1', name: 'Widget' } });
    expect(JSON.parse(res.body).product).toMatchObject({ id: 'new-id', name: 'Widget', features: ['a'] });
  });

  it('creates an opportunity only for a product the user can see', async () => {
    const body = { action: 'create-opportunity', opportunity: { productId: PRODUCT_ID, contactIds: ['c1'], value: 1000, probability: 0.4, stage: 'prospecting' } };
    expect((await load()(authed(body))).statusCode).toBe(404);
    store['crm_products'] = [{ id: PRODUCT_ID }];
    const res = await load()(authed(body));
    expect(res.statusCode).toBe(200);
    expect(inserted[0]).toMatchObject({ table: 'crm_sales_opportunities', row: { user_id: 'user-1', product_id: PRODUCT_ID, value: 1000 } });
  });

  it('creates a workflow and records a step outcome without performing any action', async () => {
    store['crm_sales_opportunities'] = [{ id: OPP_ID }];
    const created = await load()(authed({
      action: 'create-workflow',
      workflow: { opportunityId: OPP_ID, status: 'active', steps: [{ id: 'email_1', type: 'email', status: 'pending' }, { id: 'call_2', type: 'call', status: 'pending' }] },
    }));
    expect(created.statusCode).toBe(200);
    expect(inserted[0]).toMatchObject({ table: 'crm_automated_workflows', row: { user_id: 'user-1' } });

    store['crm_automated_workflows'] = [{
      id: WF_ID, opportunity_id: OPP_ID, status: 'active', current_step: 0, updated_at: '2026-01-01T00:00:00Z',
      steps: [{ id: 'email_1', type: 'email', status: 'pending' }, { id: 'call_2', type: 'call', status: 'pending' }],
    }];
    fetchMock.mockClear();
    const res = await load()(authed({ action: 'execute-workflow-step', workflowId: WF_ID, stepId: 'email_1' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).step).toMatchObject({ id: 'email_1', status: 'completed' });
    expect(updates[0]!.patch['current_step']).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled(); // nothing is sent anywhere

    expect((await load()(authed({ action: 'execute-workflow-step', workflowId: WF_ID, stepId: 'missing' }))).statusCode).toBe(404);
    expect((await load()(authed({ action: 'get-workflow', workflowId: WF_ID }))).statusCode).toBe(200);
    expect((await load()(authed({ action: 'get-workflow', workflowId: OPP_ID }))).statusCode).toBe(404);
  });
});
