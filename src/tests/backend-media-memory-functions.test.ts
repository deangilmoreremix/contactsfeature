// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { resolve, dirname } from 'path';
import { readFileSync, existsSync } from 'fs';

/**
 * Backend tests for voice-agent, video-agent, deal-heatmap, mood-preview and memory-get.
 * Each Netlify function is bundled with esbuild exactly like Netlify does (CommonJS entry that
 * requires TypeScript from ../../lib), then executed with an in-memory Supabase and a stubbed fetch.
 */

const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MY_CONTACT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CONTACT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MY_DEAL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_DEAL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const DEMO_CONTACT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

type Row = Record<string, any>;

/* ------------------------------------------------------------------ fake supabase */
function makeDb(tables: Record<string, Row[]>, opts: { failTables?: string[]; failUpdateTables?: string[] } = {}) {
  const writes: Array<{ op: 'insert' | 'update'; table: string; payload: Row }> = [];
  const get = (r: Row, path: string) => path.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), r);
  let nextId = 1;

  class Query {
    private filters: Array<(r: Row) => boolean> = [];
    private op: 'select' | 'insert' | 'update' = 'select';
    private payload: Row = {};
    private cols = '*';
    private ord: { col: string; asc: boolean } | null = null;
    private lim: number | null = null;
    constructor(private table: string) {}
    select(cols = '*') { this.cols = cols; return this; }
    eq(col: string, val: unknown) { this.filters.push((r) => get(r, col) === val); return this; }
    neq(col: string, val: unknown) { this.filters.push((r) => get(r, col) !== val); return this; }
    order(col: string, o: { ascending?: boolean } = {}) { this.ord = { col, asc: o.ascending !== false }; return this; }
    limit(n: number) { this.lim = n; return this; }
    insert(row: Row) { this.op = 'insert'; this.payload = row; return this; }
    update(patch: Row) { this.op = 'update'; this.payload = patch; return this; }
    maybeSingle() { return this.exec().then((r) => ({ data: r.data?.[0] ?? null, error: r.error })); }
    then(res: any, rej: any) { return this.exec().then(res, rej); }
    private async exec(): Promise<{ data: Row[] | null; error: any }> {
      if (opts.failTables?.includes(this.table)) return { data: null, error: { message: `${this.table} unavailable` } };
      const rows = (tables[this.table] ||= []);
      if (this.op === 'insert') {
        const row = { id: `gen-${nextId++}`, ...this.payload };
        rows.push(row);
        writes.push({ op: 'insert', table: this.table, payload: this.payload });
        return { data: [row], error: null };
      }
      const source = this.op === 'select' && this.cols.includes('contacts:')
        ? rows.map((r) => ({ ...r, contacts: (tables['contacts'] || []).find((c) => c['id'] === r['contact_id']) || null })).filter((r) => r['contacts'])
        : rows;
      const matched = source.filter((r) => this.filters.every((f) => f(r)));
      if (this.op === 'update') {
        if (opts.failUpdateTables?.includes(this.table)) return { data: null, error: { message: 'column risk_reason does not exist' } };
        matched.forEach((r) => Object.assign(r, this.payload));
        writes.push({ op: 'update', table: this.table, payload: this.payload });
        return { data: matched, error: null };
      }
      return { data: this.shape(matched), error: null };
    }
    private shape(matched: Row[]) {
      let out = matched;
      if (this.ord) {
        const { col, asc } = this.ord;
        out = [...out].sort((a, b) => (get(a, col) > get(b, col) ? 1 : -1) * (asc ? 1 : -1));
      }
      return this.lim != null ? out.slice(0, this.lim) : out;
    }
  }
  return { from: (t: string) => new Query(t), writes, tables };
}

function seed(): Record<string, Row[]> {
  return {
    contacts: [
      { id: MY_CONTACT, user_id: USER, name: 'Ada Lovelace', email: 'ada@example.com', phone: '555-111-2222', company: 'Analytical', status: 'lead' },
      { id: OTHER_CONTACT, user_id: OTHER, name: 'Eve Other', email: 'eve@example.com', company: 'Elsewhere', status: 'lead' },
      { id: DEMO_CONTACT, user_id: USER, name: 'Demo Person', email: 'demo@example.com', isMockData: true, status: 'lead' },
    ],
    deals: [
      { id: MY_DEAL, user_id: USER, contact_id: MY_CONTACT, stage: 'negotiation', value: 5000, risk_score: 10, objection_level: 8, stage_stagnation: 20, days_since_reply: 15, updated_at: '2026-01-01' },
      { id: OTHER_DEAL, user_id: 'someone-else', contact_id: OTHER_CONTACT, stage: 'proposal', value: 9000, risk_score: 95, objection_level: 2, stage_stagnation: 1, days_since_reply: 1, updated_at: '2026-01-02' },
    ],
    agent_memory: [
      { id: 'm1', contact_id: MY_CONTACT, memory_type: 'short', data: { last_message: 'hello' }, updated_at: '2026-02-01' },
      { id: 'm2', contact_id: MY_CONTACT, memory_type: 'long', data: { history_summary: 'good lead' }, updated_at: '2026-02-02' },
      { id: 'm3', contact_id: OTHER_CONTACT, memory_type: 'short', data: { secret: 'other tenant' }, updated_at: '2026-02-03' },
    ],
    voice_jobs: [],
    video_jobs: [],
  };
}

/* ------------------------------------------------------------------ harness */
// The repo is "type": "module", but Netlify treats these .js files as CommonJS. Load them in a separate
// esbuild namespace so module/exports behave as CommonJS (and TypeScript under lib/ is bundled as usual).
const commonJsFunctions = {
  name: 'netlify-commonjs',
  setup(b: any) {
    b.onResolve({ filter: /.*/ }, (a: any) => {
      if (a.kind === 'entry-point' ? false : !a.path.startsWith('.')) return undefined;
      const base = a.kind === 'entry-point' ? a.path : resolve(a.resolveDir, a.path);
      const file = ['', '.js', '.cjs'].map((e) => base + e).find((f) => existsSync(f) && /\.c?js$/.test(f));
      if (!file || !file.startsWith(FUNCTIONS_DIR)) return undefined;
      return { path: file, namespace: 'netlify-cjs' };
    });
    b.onLoad({ filter: /.*/, namespace: 'netlify-cjs' }, (a: any) => ({
      contents: readFileSync(a.path, 'utf8'), loader: 'js', resolveDir: dirname(a.path),
    }));
  },
};

const bundles = new Map<string, string>();
async function bundle(name: string): Promise<void> {
  if (bundles.has(name)) return;
  const out = await build({
    entryPoints: [resolve(FUNCTIONS_DIR, name)],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', plugins: [commonJsFunctions],
    external: ['@supabase/supabase-js', 'openai'],
  });
  bundles.set(name, out.outputFiles[0].text);
}

interface Harness {
  handler: (event: any) => Promise<{ statusCode: number; body: string }>;
  db: ReturnType<typeof makeDb>;
  fetchMock: ReturnType<typeof vi.fn>;
}

function load(name: string, dbOpts: Parameters<typeof makeDb>[1] = {}, fetchImpl?: (url: string, init: any) => any): Harness {
  const db = makeDb(seed(), dbOpts);
  const supabaseStub = {
    createClient: (_url: string, _key: string, o: any) => ({
      from: db.from,
      rpc: async () => ({ data: true, error: null }),
      auth: {
        getUser: async () =>
          o?.global?.headers?.Authorization === 'Bearer good'
            ? { data: { user: { id: USER } }, error: null }
            : { data: { user: null }, error: { message: 'invalid' } },
      },
    }),
  };
  const fetchMock = vi.fn(async (url: string, init: any) => {
    if (fetchImpl) return fetchImpl(url, init);
    throw new Error(`Unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  const mod = { exports: {} as any };
  const req = (id: string) => {
    if (id === '@supabase/supabase-js') return supabaseStub;
    throw new Error(`Unexpected require: ${id}`);
  };
  new Function('require', 'module', 'exports', '__dirname', bundles.get(name)!)(req, mod, mod.exports, FUNCTIONS_DIR);
  return { handler: mod.exports.handler, db, fetchMock };
}

const ev = (body: unknown, auth: string | null = 'Bearer good', method = 'POST') => ({
  httpMethod: method,
  headers: auth ? { authorization: auth } : {},
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const parse = (r: { body: string }) => JSON.parse(r.body);

const responsesOk = (text: string) => ({
  ok: true, status: 200,
  json: async () => ({
    id: 'resp_1', status: 'completed', model: 'm',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }),
});
const speechOk = () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer });
const bodyOf = (call?: any[]) => JSON.parse(call![1].body);

beforeAll(async () => {
  await Promise.all(['voice-agent.js', 'video-agent.js', 'deal-heatmap.js', 'mood-preview.js', 'memory-get.js'].map(bundle));
  process.env['SUPABASE_URL'] = 'https://example.supabase.co';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service-key';
  process.env['SUPABASE_ANON_KEY'] = 'anon-key';
  process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env['VIDEO_RENDER_URL'];
});

/* ------------------------------------------------------------------ shared auth contract */
const FUNCTIONS: Array<[string, Record<string, unknown>]> = [
  ['voice-agent.js', { contactId: MY_CONTACT, script: 'Hi {{name}}' }],
  ['video-agent.js', { contactId: MY_CONTACT, productUrl: 'https://example.com/offer', goal: 'demo' }],
  ['deal-heatmap.js', { dealId: MY_DEAL }],
  ['mood-preview.js', { contactId: MY_CONTACT }],
  ['memory-get.js', { contactId: MY_CONTACT }],
];

describe.each(FUNCTIONS)('%s authentication', (file, validBody) => {
  it('rejects a missing Authorization header with 401 and no side effects', async () => {
    const h = load(file);
    const res = await h.handler(ev(validBody, null));
    expect(res.statusCode).toBe(401);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });

  it('rejects an invalid token with 401', async () => {
    const h = load(file);
    expect((await h.handler(ev(validBody, 'Bearer nope'))).statusCode).toBe(401);
  });

  it('answers CORS preflight and rejects GET', async () => {
    const h = load(file);
    expect((await h.handler({ httpMethod: 'OPTIONS', headers: {} })).statusCode).toBe(200);
    expect((await h.handler(ev({}, 'Bearer good', 'GET'))).statusCode).toBe(405);
  });

  it('rejects malformed JSON with 400', async () => {
    const h = load(file);
    expect((await h.handler(ev('{not json'))).statusCode).toBe(400);
  });
});

/* ------------------------------------------------------------------ voice-agent */
describe('voice-agent', () => {
  const voiceFetch = (url: string) =>
    url.includes('/v1/responses') ? responsesOk('Hi Ada, quick note about SmartCRM. Call me back when you can.') : speechOk();

  it('validates input', async () => {
    const h = load('voice-agent.js');
    expect((await h.handler(ev({ script: 'x' }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: MY_CONTACT }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: MY_CONTACT, script: 'x'.repeat(3001) }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: 'not-a-uuid', script: 'x' }))).statusCode).toBe(400);
  });

  it("does not let a user use another user's contact", async () => {
    const h = load('voice-agent.js', {}, voiceFetch);
    const res = await h.handler(ev({ contactId: OTHER_CONTACT, script: 'Hi' }));
    expect(res.statusCode).toBe(404);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });

  it('generates a script via the Responses API, synthesizes audio and saves a ready job without sending', async () => {
    const h = load('voice-agent.js', {}, voiceFetch);
    const res = await h.handler(ev({ contactId: MY_CONTACT, script: 'Mention the pricing change' }));
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(body).toMatchObject({ contactId: MY_CONTACT, status: 'ready', delivered: false, jobId: expect.any(String) });
    expect(body.script).toContain('Hi Ada');
    expect(body.audioUrl.startsWith('data:audio/mpeg;base64,')).toBe(true);
    expect(body.demo).toBeUndefined();

    const urls = h.fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toEqual(['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/audio/speech']);
    const rb = bodyOf(h.fetchMock.mock.calls[0]);
    expect(rb).not.toHaveProperty('temperature');
    expect(rb).not.toHaveProperty('max_tokens');
    expect(rb.input).toContain('Mention the pricing change');
    expect(rb.input).not.toContain('ada@example.com'); // no contact PII in the prompt
    expect(bodyOf(h.fetchMock.mock.calls[1]).input).toContain('Hi Ada');

    const job = h.db.writes.find((w) => w.table === 'voice_jobs')!;
    expect(job.payload).toMatchObject({ contact_id: MY_CONTACT, status: 'ready', audio_mime: 'audio/mpeg' });
    expect(h.db.tables['agent_memory']!.some((m) => m['contact_id'] === MY_CONTACT && m['memory_type'] === 'short' && m['data'].last_channel === 'voice')).toBe(true);
  });

  it('verbatim mode skips the model call but still synthesizes', async () => {
    const h = load('voice-agent.js', {}, voiceFetch);
    const res = await h.handler(ev({ contactId: MY_CONTACT, script: 'Hello {{first_name}} from {{company}}', verbatim: true }));
    expect(parse(res).script).toBe('Hello Ada from Analytical');
    expect(h.fetchMock.mock.calls.map((c) => c[0])).toEqual(['https://api.openai.com/v1/audio/speech']);
  });

  it('surfaces a synthesis failure as 502 and records a failed job (no fake audio)', async () => {
    const h = load('voice-agent.js', {}, (url) =>
      url.includes('/v1/responses') ? responsesOk('script text') : { ok: false, status: 500, json: async () => ({ error: { message: 'tts down' } }) });
    const res = await h.handler(ev({ contactId: MY_CONTACT, script: 'Hi' }));
    expect(res.statusCode).toBe(502);
    // Upstream detail ('tts down') is logged server-side only; the client gets a generic message + correlation id.
    expect(parse(res).error).not.toContain('tts down');
    expect(parse(res).correlationId).toBeTruthy();
    const job = h.db.writes.find((w) => w.table === 'voice_jobs')!;
    expect(job.payload).toMatchObject({ status: 'failed' });
    expect(job.payload['audio_base64']).toBeUndefined();
  });

  it('demo request makes no external call and no database write', async () => {
    const h = load('voice-agent.js');
    const res = await h.handler(ev({ contactId: 'demo-123', script: 'Hi {{name}}', demo: true, contact: { name: 'Sam Demo' } }));
    expect(res.statusCode).toBe(200);
    expect(parse(res)).toMatchObject({ demo: true, status: 'demo', delivered: false });
    expect(parse(res).audioUrl).toBeUndefined();
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });

  it('a stored demo contact record is treated as demo (no OpenAI)', async () => {
    const h = load('voice-agent.js');
    const res = await h.handler(ev({ contactId: DEMO_CONTACT, script: 'Hi' }));
    expect(parse(res).demo).toBe(true);
    expect(h.fetchMock).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ video-agent */
describe('video-agent', () => {
  const plan = {
    script: 'Hi Ada, here is a quick walkthrough.',
    storyboard: [{ scene: 1, durationSeconds: 10, visual: 'Landing page', narration: 'Intro', onScreenText: 'Welcome' }],
  };
  const videoFetch = () => responsesOk(JSON.stringify(plan));

  it('validates contactId, productUrl and goal', async () => {
    const h = load('video-agent.js', {}, videoFetch);
    expect((await h.handler(ev({ productUrl: 'https://a.com' }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: MY_CONTACT }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: MY_CONTACT, productUrl: 'javascript:alert(1)' }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: MY_CONTACT, productUrl: 'https://u:p@a.com' }))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: MY_CONTACT, productUrl: 'https://a.com', goal: 'weird' }))).statusCode).toBe(400);
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it("does not let a user use another user's contact", async () => {
    const h = load('video-agent.js', {}, videoFetch);
    const res = await h.handler(ev({ contactId: OTHER_CONTACT, productUrl: 'https://a.com' }));
    expect(res.statusCode).toBe(404);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });

  it('saves the plan and reports needs_provider honestly when no render provider is configured', async () => {
    const h = load('video-agent.js', {}, videoFetch);
    const res = await h.handler(ev({ contactId: MY_CONTACT, productUrl: 'https://example.com/offer', goal: 'followup' }));
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(body).toMatchObject({ status: 'needs_provider', videoUrl: null, script: plan.script, storyboard: plan.storyboard });
    expect(body.message).toContain('VIDEO_RENDER_URL');

    const req = bodyOf(h.fetchMock.mock.calls[0]);
    expect(req.tools).toEqual([{ type: 'web_search', filters: { allowed_domains: ['example.com'] } }]);
    expect(req.text.format.type).toBe('json_schema');
    expect(req).not.toHaveProperty('temperature');

    const job = h.db.writes.find((w) => w.table === 'video_jobs')!;
    expect(job.payload).toMatchObject({ contact_id: MY_CONTACT, template: 'followup', status: 'needs_provider' });
    expect(job.payload['props'].storyboard).toEqual(plan.storyboard);
  });

  it('queues the job when a render provider is configured, still without a video url', async () => {
    process.env['VIDEO_RENDER_URL'] = 'https://render.example.com/render';
    const h = load('video-agent.js', {}, videoFetch);
    const res = await h.handler(ev({ contactId: MY_CONTACT, productUrl: 'https://example.com' }));
    expect(parse(res)).toMatchObject({ status: 'queued', videoUrl: null });
    expect(h.db.writes.find((w) => w.table === 'video_jobs')!.payload).toMatchObject({ status: 'pending' });
    // the render provider is never called inline
    expect(h.fetchMock.mock.calls.every((c) => String(c[0]).includes('api.openai.com'))).toBe(true);
  });

  it('turns a model failure into a visible error and saves nothing', async () => {
    const h = load('video-agent.js', {}, () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) }));
    const res = await h.handler(ev({ contactId: MY_CONTACT, productUrl: 'https://example.com' }));
    expect(res.statusCode).toBe(502);
    expect(h.db.writes.filter((w) => w.table === 'video_jobs')).toHaveLength(0);
  });

  it('demo request makes no external call and no database write', async () => {
    const h = load('video-agent.js');
    const res = await h.handler(ev({ contactId: 'demo-1', productUrl: 'https://example.com', demo: true }));
    expect(parse(res)).toMatchObject({ demo: true, status: 'demo', videoUrl: null });
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ deal-heatmap */
describe('deal-heatmap', () => {
  const riskFetch = () => responsesOk(JSON.stringify({ risk_score: 72, reason: 'Silent for 15 days with heavy objections.', next_action: 'Call the champion.' }));

  it('requires a dealId and a valid uuid', async () => {
    const h = load('deal-heatmap.js', {}, riskFetch);
    expect((await h.handler(ev({}))).statusCode).toBe(400);
    expect((await h.handler(ev({ dealId: 'abc' }))).statusCode).toBe(400);
  });

  it("returns 404 for another user's deal and for a missing deal, without calling OpenAI", async () => {
    const h = load('deal-heatmap.js', {}, riskFetch);
    expect((await h.handler(ev({ dealId: OTHER_DEAL }))).statusCode).toBe(404);
    expect((await h.handler(ev({ dealId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }))).statusCode).toBe(404);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });

  it('scores the deal with the thinking tier, persists the result and returns the panel contract', async () => {
    const h = load('deal-heatmap.js', {}, riskFetch);
    const res = await h.handler(ev({ dealId: MY_DEAL }));
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(body).toMatchObject({ dealId: MY_DEAL, risk_score: 72, next_action: 'Call the champion.', persisted: true });
    expect(body.reason).toContain('Silent');
    expect(body.factors).toMatchObject({ replyFrequency: 0.5, stageDuration: 0.67, objections: 0.8, stage: 'negotiation' });

    const req = bodyOf(h.fetchMock.mock.calls[0]);
    expect(req.reasoning.effort).toBe('high');
    expect(req).not.toHaveProperty('temperature');
    expect(req.input).not.toContain('ada@example.com');

    expect(h.db.tables['deals']!.find((d) => d['id'] === MY_DEAL)).toMatchObject({ risk_score: 72, next_action: 'Call the champion.' });
    expect(h.db.tables['deals']!.find((d) => d['id'] === OTHER_DEAL)!['risk_score']).toBe(95); // untouched
  });

  it('still returns the computed result when persisting fails (migration not applied) and says so', async () => {
    const h = load('deal-heatmap.js', { failUpdateTables: ['deals'] }, riskFetch);
    const body = parse(await h.handler(ev({ dealId: MY_DEAL })));
    expect(body).toMatchObject({ risk_score: 72, persisted: false });
    expect(body.persist_error).toContain('risk_reason');
  });

  it('rejects an invalid model answer instead of inventing a score', async () => {
    const h = load('deal-heatmap.js', {}, () => responsesOk(JSON.stringify({ risk_score: 'high', reason: 'x', next_action: 'y' })));
    const res = await h.handler(ev({ dealId: MY_DEAL }));
    expect(res.statusCode).toBe(502);
  });

  it('list mode returns only the caller\'s open deals', async () => {
    const h = load('deal-heatmap.js');
    const body = parse(await h.handler(ev({ list: true })));
    expect(body.deals.map((d: any) => d.deal_id)).toEqual([MY_DEAL]);
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('demo request is deterministic, flagged, makes no external call and writes nothing', async () => {
    const h = load('deal-heatmap.js');
    const res = await h.handler(ev({ dealId: 'demo-deal-1', demo: true }));
    expect(parse(res)).toMatchObject({ demo: true, persisted: false, dealId: 'demo-deal-1' });
    expect(typeof parse(res).risk_score).toBe('number');
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.db.writes).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ mood-preview */
describe('mood-preview', () => {
  it('requires contactId (and a UUID for real contacts)', async () => {
    const h = load('mood-preview.js');
    expect((await h.handler(ev({}))).statusCode).toBe(400);
    expect((await h.handler(ev({ contactId: 'nope' }))).statusCode).toBe(400);
  });

  it("does not reveal another user's contact", async () => {
    const h = load('mood-preview.js');
    expect((await h.handler(ev({ contactId: OTHER_CONTACT }))).statusCode).toBe(404);
  });

  it('computes the mood rule-based (no AI call) and returns safe contact/deal context without email or phone', async () => {
    const h = load('mood-preview.js');
    const res = await h.handler(ev({ contactId: MY_CONTACT }));
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(body).toMatchObject({ contactId: MY_CONTACT, mood: 'urgent' }); // objection_level 8 >= 7
    expect(body.reason).toContain('Objection level');
    expect(body.contact).toMatchObject({ id: MY_CONTACT, name: 'Ada Lovelace' });
    expect(body.deal).toMatchObject({ id: MY_DEAL, stage: 'negotiation' });
    expect(JSON.stringify(body)).not.toContain('ada@example.com');
    expect(JSON.stringify(body)).not.toContain('555-111-2222');
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('returns deal: null for a contact without deals', async () => {
    const h = load('mood-preview.js');
    h.db.tables['deals'] = [];
    const body = parse(await h.handler(ev({ contactId: MY_CONTACT })));
    expect(body).toMatchObject({ mood: 'friendly', deal: null });
  });

  it('demo request is flagged and does not read the database', async () => {
    const h = load('mood-preview.js');
    h.db.tables['contacts'] = [];
    const body = parse(await h.handler(ev({ contactId: 'demo-9', demo: true })));
    expect(body).toMatchObject({ demo: true, mood: 'precision' });
  });
});

/* ------------------------------------------------------------------ memory-get */
describe('memory-get', () => {
  it('requires contactId', async () => {
    const h = load('memory-get.js');
    expect((await h.handler(ev({}))).statusCode).toBe(400);
  });

  it("never returns another tenant's memory", async () => {
    const h = load('memory-get.js');
    const res = await h.handler(ev({ contactId: OTHER_CONTACT }));
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('other tenant');
  });

  it('returns the three layers grouped as the panel expects', async () => {
    const h = load('memory-get.js');
    const res = await h.handler(ev({ contactId: MY_CONTACT }));
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(body.contactId).toBe(MY_CONTACT);
    expect(body.memory.short).toEqual([{ id: 'm1', memory_type: 'short', data: { last_message: 'hello' }, updated_at: '2026-02-01' }]);
    expect(body.memory.mid).toEqual([]);
    expect(body.memory.long[0].data.history_summary).toBe('good lead');
    expect(body.demo).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('other tenant');
  });

  it('reports a database failure instead of pretending memory is empty', async () => {
    const h = load('memory-get.js', { failTables: ['agent_memory'] });
    const res = await h.handler(ev({ contactId: MY_CONTACT }));
    expect(res.statusCode).toBe(500);
    expect(parse(res).error).not.toContain('agent_memory');
    expect(parse(res).correlationId).toBeTruthy();
  });

  it('demo request is flagged and returns sample layers only', async () => {
    const h = load('memory-get.js');
    h.db.tables['agent_memory'] = [];
    const body = parse(await h.handler(ev({ contactId: 'sample-1', demo: true })));
    expect(body.demo).toBe(true);
    expect(body.memory.short[0].data.demo).toBe(true);
  });
});

beforeEach(() => { vi.restoreAllMocks(); });
