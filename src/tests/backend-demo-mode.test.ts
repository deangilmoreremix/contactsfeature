import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { isDemoRequest as edgeIsDemoRequest } from '../../supabase/functions/_shared/demo';

const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');
const EDGE_DIR = resolve(__dirname, '../../supabase/functions');

// Loads a Netlify CommonJS file (the package is "type": "module"); relative requires resolve to .js/.cjs.
function loadCjs(file: string, stubs: Record<string, unknown> = {}, cache = new Map<string, any>()): any {
  const path = resolve(FUNCTIONS_DIR, file);
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} as any };
  cache.set(path, module.exports);
  const localRequire = (id: string) => {
    if (id in stubs) return stubs[id];
    if (id.startsWith('./')) {
      const candidates = [id, `${id}.js`, `${id}.cjs`];
      const found = candidates.find((c) => existsSync(resolve(FUNCTIONS_DIR, c)) && /\.c?js$/.test(c));
      if (!found) throw new Error(`Cannot resolve ${id}`);
      return loadCjs(found, stubs, cache);
    }
    if (id === 'crypto') return require('crypto');
    throw new Error(`Unexpected require in test: ${id}`);
  };
  new Function('require', 'module', 'exports', '__dirname', readFileSync(path, 'utf8'))(
    localRequire, module, module.exports, dirname(path)
  );
  cache.set(path, module.exports);
  return module.exports;
}

const UUID = '11111111-1111-4111-8111-111111111111';
const REAL_CONTACT = { id: UUID, name: 'Real Person', company: 'Real Co', title: 'CTO', email: 'real@realco.test', industry: 'SaaS' };
const DEMO_SNAPSHOT = { name: 'Demo Person', company: 'Demo Co', title: 'VP Sales', email: 'demo@democo.test', isMockData: true };
const REAL_DEAL = { id: '55555555-5555-4555-8555-555555555555', name: 'Real Deal', company: 'Real Co', value: 1000 };

const JSON_REPLY = JSON.stringify({ subject: 'Real subject', body: 'Real body', questions: [], insights: [], ok: true });
const message = (text: string) => ({
  id: 'resp_1', status: 'completed', model: 'm',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
});
const sseResponse = (text: string) => {
  const enc = new TextEncoder();
  const frames = [
    `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: text })}\n\n`,
    `data: ${JSON.stringify({ type: 'response.completed', response: message(text) })}\n\n`,
  ];
  return {
    ok: true, status: 200,
    json: async () => ({}),
    body: (async function* () { for (const f of frames) yield enc.encode(f); })(),
  };
};

/** Every netlify function with demo support: slug, how to build real/demo bodies, response shape. */
type Case = { slug: string; real: Record<string, unknown>; demoKey?: 'contact' | 'deal' | 'recipient'; wrapped: boolean; usesOpenAI: boolean; stream?: boolean };
const CASES: Case[] = [
  { slug: 'cold-email-sdr', real: { contactId: UUID }, wrapped: false, usesOpenAI: true, stream: true },
  { slug: 'follow-up-sdr', real: { contactId: UUID }, wrapped: false, usesOpenAI: true, stream: true },
  { slug: 'win-back-sdr', real: { contactId: UUID }, wrapped: false, usesOpenAI: true, stream: true },
  { slug: 'discovery-sdr', real: { contactId: UUID }, wrapped: false, usesOpenAI: true },
  { slug: 'objection-handler-sdr', real: { contactId: UUID, objection: 'too expensive' }, wrapped: false, usesOpenAI: true },
  { slug: 'reactivation-sdr', real: { contactId: UUID }, wrapped: false, usesOpenAI: true },
  { slug: 'proposal-generator', real: { contactId: UUID }, wrapped: false, usesOpenAI: true },
  { slug: 'ai-enrichment', real: { contactId: UUID }, wrapped: false, usesOpenAI: false },
  { slug: 'email-composer', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true, stream: true },
  { slug: 'ai-insights', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true, stream: true },
  { slug: 'communication-optimization', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true },
  { slug: 'discovery-questions', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true },
  { slug: 'deal-health-analysis', real: { deal: REAL_DEAL }, demoKey: 'deal', wrapped: true, usesOpenAI: true },
  { slug: 'lead-nurturing', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true },
  { slug: 'adaptive-playbook', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true },
  { slug: 'sales-forecasting', real: { contact: REAL_CONTACT }, wrapped: true, usesOpenAI: true },
  { slug: 'email-analyzer', real: { content: { subject: 'Hi', body: 'Hello there' }, recipient: REAL_CONTACT }, demoKey: 'recipient', wrapped: true, usesOpenAI: true },
];

describe('netlify functions: demo mode vs real mode', () => {
  const fetchMock = vi.fn();
  const getUser = vi.fn();
  const fromSpy = vi.fn();
  const insertSpy = vi.fn();

  // Chainable Supabase stub: every builder method returns the chain; awaiting it resolves a row.
  const makeChain = (table: string) => {
    const row = table === 'contacts' ? { id: UUID, name: 'Real Person', firstname: 'Real', company: 'Real Co', title: 'CTO', email: 'real@realco.test', industry: 'SaaS' } : table === 'deals' ? { id: '55555555-5555-4555-8555-555555555555', user_id: UUID } : null;
    const result = { data: table === 'contacts' ? row : table === 'deals' ? null : [], error: null };
    const chain: any = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') return (res: (v: unknown) => unknown) => res(result);
        if (prop === 'insert' || prop === 'upsert' || prop === 'update' || prop === 'delete') {
          return (...args: unknown[]) => { insertSpy(table, ...args); return chain; };
        }
        if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve({ data: row, error: null });
        return () => chain;
      },
    });
    return chain;
  };
  const supabaseStub = { from: (table: string) => { fromSpy(table); return makeChain(table); }, rpc: async () => ({ data: true, error: null }) };
  const stubs = {
    '@supabase/supabase-js': { createClient: () => supabaseStub },
    './_supabaseClient': { supabase: supabaseStub, getUserClient: () => ({ auth: { getUser } }) },
  };

  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    process.env['SUPABASE_URL'] = 'http://localhost';
    process.env['SUPABASE_ANON_KEY'] = 'anon';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fromSpy.mockReset();
    insertSpy.mockReset();
    getUser.mockReset();
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    // Streaming requests (stream:true) get an SSE body, everything else a JSON Responses API reply.
    fetchMock.mockImplementation(async (_url: string, init: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      if (body.stream) return sseResponse(JSON_REPLY);
      return { ok: true, status: 200, json: async () => message(JSON_REPLY) };
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const call = async (slug: string, body: unknown, headers: Record<string, string> = {}) => {
    const { handler } = loadCjs(`${slug}.js`, stubs, new Map());
    return handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good', ...headers }, body: JSON.stringify(body) });
  };
  const parse = (res: any) => JSON.parse(res.body);
  const openAiCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('api.openai.com'));

  for (const c of CASES) {
    const key = c.demoKey ?? 'contact';
    const demoBodies: Array<[string, Record<string, unknown>]> = [
      ['demo:true flag', { ...c.real, demo: true, [key]: { ...(c.real[key] as object | undefined), name: 'Demo Person', company: 'Demo Co' } }],
      ['isMockData snapshot', { ...c.real, [key]: { ...DEMO_SNAPSHOT, id: 'mock-1' } }],
      ['dataSource=mock snapshot', { ...c.real, [key]: { name: 'Demo Person', company: 'Demo Co', dataSource: 'mock' } }],
      ['createdBy=demo snapshot', { ...c.real, [key]: { name: 'Demo Person', company: 'Demo Co', createdBy: 'demo' } }],
    ];

    describe(c.slug, () => {
      for (const [label, body] of demoBodies) {
        it(`demo (${label}) -> flagged demo output, no OpenAI call, no database access`, async () => {
          const res = await call(c.slug, body);
          expect(res.statusCode).toBe(200);
          const out = parse(res);
          expect(out.demo).toBe(true);
          if (c.wrapped) {
            expect(out.success).toBe(true);
            expect(out.data.demo).toBe(true);
          }
          expect(openAiCalls()).toHaveLength(0);
          expect(fetchMock).not.toHaveBeenCalled();
          expect(fromSpy).not.toHaveBeenCalled();
          expect(insertSpy).not.toHaveBeenCalled();
        });
      }

      it('real request is never demo output and uses the live backend path', async () => {
        const res = await call(c.slug, c.real);
        expect(res.statusCode).toBe(200);
        const out = parse(res);
        expect(out.demo).toBeUndefined();
        if (out.data) expect(out.data.demo).toBeUndefined();
        expect(JSON.stringify(out)).not.toContain('Demo data');
        expect(JSON.stringify(out)).not.toContain('[Demo content]');
        if (c.usesOpenAI) {
          const calls = openAiCalls();
          expect(calls.length).toBeGreaterThan(0);
          expect(String(calls[0][0])).toBe('https://api.openai.com/v1/responses');
        }
      });

      if (c.usesOpenAI) {
        it('real request with OpenAI failing returns an error, never demo output', async () => {
          fetchMock.mockReset();
          fetchMock.mockResolvedValue({
            ok: false, status: 500, body: null,
            json: async () => ({ error: { message: 'upstream down' } }),
          });
          const res = await call(c.slug, c.real);
          const out = parse(res);
          expect(out.demo).toBeUndefined();
          if (out.data) expect(out.data.demo).toBeUndefined();
          expect(JSON.stringify(out)).not.toContain('Demo data');
          expect(JSON.stringify(out)).not.toContain('[Demo content]');
          if (!c.stream) expect(res.statusCode).toBeGreaterThanOrEqual(400);
        });
      }

      if (c.stream) {
        it('demo + Accept: text/event-stream -> flagged SSE complete event, no OpenAI call', async () => {
          const res = await call(c.slug, demoBodies[0][1], { accept: 'text/event-stream' });
          expect(res.statusCode).toBe(200);
          expect(res.headers['Content-Type']).toBe('text/event-stream');
          const frames = String(res.body).split('\n\n').filter(Boolean).map((f: string) => f.replace(/^data: /, ''));
          expect(frames[frames.length - 1]).toBe('[DONE]');
          const complete = JSON.parse(frames[0]);
          expect(complete.type).toBe('complete');
          expect(complete.data.demo).toBe(true);
          expect(fetchMock).not.toHaveBeenCalled();
        });
      }
    });
  }

  it('demo output keeps the shapes the SDR panels consume', async () => {
    expect(parse(await call('cold-email-sdr', { demo: true, contact: { name: 'A B', company: 'X' } }))).toMatchObject({ subject: expect.any(String), body: expect.any(String), sent: false, demo: true });
    expect(parse(await call('follow-up-sdr', { demo: true, followUpNumber: 2 }))).toMatchObject({ followUpNumber: 2, sent: false, demo: true });
    expect(parse(await call('win-back-sdr', { demo: true }))).toMatchObject({ churnReason: expect.any(String), winBackOffer: expect.any(String), demo: true });
    expect(parse(await call('discovery-sdr', { demo: true }))).toMatchObject({ research: expect.any(Object), qualification: expect.any(Object), nextActions: expect.any(Array), demo: true });
    expect(parse(await call('objection-handler-sdr', { demo: true, objection: 'price' }))).toMatchObject({ objection: 'price', response: expect.any(String), demo: true });
    expect(parse(await call('reactivation-sdr', { demo: true }))).toMatchObject({ subject: expect.any(String), body: expect.any(String), demo: true });
    expect(parse(await call('discovery-questions', { demo: true, contact: { id: 'x' } })).data.questions.length).toBeGreaterThan(0);
    expect(parse(await call('deal-health-analysis', { demo: true })).data).toMatchObject({ healthScore: expect.any(Number), riskLevel: expect.any(String) });
  });

  it('demo is only honoured for body.demo === true (not truthy strings) or a flagged snapshot', async () => {
    const res = await call('cold-email-sdr', { contactId: UUID, demo: 'true', contact: { name: 'x', isMockData: false } });
    expect(parse(res).demo).toBeUndefined();
    expect(openAiCalls().length).toBeGreaterThan(0);
  });

  it('demo requests still require authentication', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: 'bad jwt' } });
    const { handler } = loadCjs('cold-email-sdr.js', stubs, new Map());
    const res = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer nope' }, body: JSON.stringify({ demo: true }) });
    expect(res.statusCode).toBe(401);
  });

  it('.cjs entrypoints re-export the same demo-aware handlers', async () => {
    for (const n of ['cold-email-sdr', 'discovery-sdr', 'follow-up-sdr', 'objection-handler-sdr', 'reactivation-sdr', 'win-back-sdr']) {
      const cjs = loadCjs(`${n}.cjs`, stubs, new Map());
      const res = await cjs.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify({ demo: true, objection: 'x' }) });
      expect(parse(res).demo).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('flag name consistency', () => {
  it('shared netlify detector and edge detector agree', () => {
    const { isDemoRequest } = loadCjs('_demo.js');
    const samples: unknown[] = [
      { demo: true }, { demo: 'true' }, { demo: false }, {}, null,
      { contact: { isMockData: true } }, { contact: { dataSource: 'mock' } }, { contact: { createdBy: 'demo' } },
      { contact: { dataSource: 'crm' } }, { deal: { isMockData: true } }, { recipient: { createdBy: 'demo' } },
    ];
    for (const s of samples) expect(edgeIsDemoRequest(s)).toBe(isDemoRequest(s));
    expect(isDemoRequest({ demo: true })).toBe(true);
    expect(isDemoRequest({ demo: 1 })).toBe(false);
  });

  it('every demo fixture is flagged with the single key `demo: true`', () => {
    const { buildDemoResponse } = loadCjs('_demo.js');
    const slugs = CASES.map((c) => c.slug);
    for (const slug of slugs) {
      const out = buildDemoResponse(slug, { contact: { name: 'A', company: 'B' } });
      expect(out, slug).not.toBeNull();
      expect(out.demo, slug).toBe(true);
      expect(Object.keys(out).filter((k) => /demo|mock/i.test(k)), slug).toEqual(['demo']);
    }
  });

  const EDGE_FUNCTIONS = ['email-composer', 'email-analyzer', 'email-templates', 'personalized-messages', 'smart-score'];
  for (const fn of EDGE_FUNCTIONS) {
    it(`edge function ${fn} uses the shared detector and flags demo output`, () => {
      const src = readFileSync(resolve(EDGE_DIR, fn, 'index.ts'), 'utf8');
      expect(src).toMatch(/import \{ isDemoRequest \} from ["']\.\.\/_shared\/demo\.ts["']/);
      expect(src).toMatch(/isDemoRequest\(/);
      expect(src).toMatch(/demo: true/);
      expect(src).not.toMatch(/demo: ?"true"|isDemo:|is_demo|isMock:/);
    });
  }

  it('edge demo branches return before the OpenAI helper is used', () => {
    for (const fn of ['email-composer', 'email-analyzer']) {
      const src = readFileSync(resolve(EDGE_DIR, fn, 'index.ts'), 'utf8');
      const demoAt = src.indexOf('isDemoRequest(requestBody)');
      expect(demoAt, fn).toBeGreaterThan(-1);
      expect(demoAt, fn).toBeLessThan(src.indexOf('await createJson('));
      const keyAt = src.indexOf('OPENAI_API_KEY'); // BYOK edge code resolves the user's key instead of the env var
      if (keyAt > -1) expect(demoAt, fn).toBeLessThan(keyAt);
    }
  });
});
