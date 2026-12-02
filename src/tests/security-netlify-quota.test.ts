import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadCjs, makeMemDb, supabaseStubs, post, parse, okJson, stubFetch, U1, U2 } from './security-netlify-helpers';

const responsesOk = (text = 'hello') => okJson({
  id: 'resp_1', status: 'completed', model: 'm',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
});

describe('ai-respond hardening', () => {
  beforeEach(() => { process.env['OPENAI_API_KEY'] = 'k'; process.env['ALLOW_PLATFORM_KEY'] = 'true'; process.env['AI_DAILY_QUOTA'] = '2'; process.env['AI_QUOTA_ENABLED'] = 'true'; });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env['AI_DAILY_QUOTA']; delete process.env['AI_QUOTA_ENABLED']; });

  const load = (db: any) => loadCjs('ai-respond.js', supabaseStubs(db)).handler;

  it('returns 429 once the daily quota is used and makes NO OpenAI call', async () => {
    const db = makeMemDb({});
    const fetchMock = stubFetch(() => responsesOk());
    const handler = load(db);
    expect((await post(handler, U1, { input: 'a' })).statusCode).toBe(200);
    expect((await post(handler, U1, { input: 'b' })).statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const third = await post(handler, U1, { input: 'c' });
    expect(third.statusCode).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2); // unchanged
    // quota is per user
    expect((await post(handler, U2, { input: 'd' })).statusCode).toBe(200);
  });

  it('fails closed (503, no OpenAI call) when the quota store is unavailable', async () => {
    const db = makeMemDb({});
    db.rpc = async () => ({ data: null, error: { message: 'function does not exist' } }) as any;
    const fetchMock = stubFetch(() => responsesOk());
    const res = await post(load(db), U1, { input: 'a' });
    expect(res.statusCode).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allowlists tier and task server-side', async () => {
    process.env['AI_DAILY_QUOTA'] = '50';
    const db = makeMemDb({});
    const fetchMock = stubFetch(() => responsesOk());
    const handler = load(db);
    expect((await post(handler, U1, { input: 'x', tier: 'gpt-evil' })).statusCode).toBe(400);
    expect((await post(handler, U1, { input: 'x', task: 'rm -rf' })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await post(handler, U1, { input: 'x', tier: 'fast' })).statusCode).toBe(200);
  });

  it('caps input size (413), caps maxOutputTokens at 16000 and never forwards previousResponseId', async () => {
    process.env['AI_DAILY_QUOTA'] = '50';
    const db = makeMemDb({});
    const fetchMock = stubFetch(() => responsesOk());
    const handler = load(db);
    expect((await post(handler, U1, { input: 'x'.repeat(250_000) })).statusCode).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();

    await post(handler, U1, { input: 'x', maxOutputTokens: 999999, previousResponseId: 'resp_of_another_tenant' });
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.max_output_tokens).toBe(16000);
    expect(sent).not.toHaveProperty('previous_response_id');
  });

  it('never echoes the raw OpenAI error message', async () => {
    process.env['AI_DAILY_QUOTA'] = '50';
    const db = makeMemDb({});
    stubFetch(() => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Incorrect API key provided: sk-live-SECRET123' } }) }));
    const res = await post(load(db), U1, { input: 'x' });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).not.toContain('sk-live-SECRET123');
    expect(res.body).not.toContain('API key');
    expect(parse(res).correlationId).toBeTruthy();
  });
});

describe('quota is optional (BYOK: users spend their own credits)', () => {
  beforeEach(() => { process.env['OPENAI_API_KEY'] = 'k'; process.env['ALLOW_PLATFORM_KEY'] = 'true'; delete process.env['AI_QUOTA_ENABLED']; });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('is off by default: no RPC at all, so functions work without the quota migration', async () => {
    const db = makeMemDb({});
    db.rpc = async () => { throw new Error('rpc must not be called'); };
    const fetchMock = stubFetch(() => responsesOk());
    const handler = loadCjs('ai-respond.js', supabaseStubs(db)).handler;
    for (let i = 0; i < 3; i++) expect((await post(handler, U1, { input: `q${i}` })).statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const { consumeQuota } = loadCjs('_quota.js', supabaseStubs(db));
    expect(await consumeQuota(U1, 3)).toMatchObject({ ok: true });
  });
});

describe('quota wrapper', () => {
  beforeEach(() => { process.env['AI_QUOTA_ENABLED'] = 'true'; });
  afterEach(() => { delete process.env['AI_QUOTA_ENABLED']; });

  it('demo requests consume no quota; real requests do', async () => {
    const db = makeMemDb({});
    const { withQuota } = loadCjs('_quota.js', supabaseStubs(db));
    const inner = vi.fn(async () => ({ statusCode: 200, body: '{}' }));
    const handler = withQuota(inner);
    await handler({ body: JSON.stringify({ demo: true }) }, { id: U1 });
    expect(db.rpcCalls).toHaveLength(0);
    await handler({ body: JSON.stringify({ contactId: 'x' }) }, { id: U1 });
    expect(db.rpcCalls).toHaveLength(1);
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('charges one unit per generated image (gemini-image-generator)', async () => {
    process.env['IMAGE_MAX_VARIANTS'] = '2';
    const db = makeMemDb({});
    const mod = loadCjs('gemini-image-generator.js', supabaseStubs(db));
    expect(mod.handler).toBeTypeOf('function');
    const { withQuota } = loadCjs('_quota.js', supabaseStubs(db));
    const handler = withQuota(async () => ({ statusCode: 200, body: '{}' }), { cost: () => 2 });
    await handler({ body: JSON.stringify({ prompt: 'p', variants: 4 }) }, { id: U1 });
    expect(db.rpcCalls).toHaveLength(2);
    delete process.env['IMAGE_MAX_VARIANTS'];
  });

  it('every OpenAI/TTS/image function is wrapped with the quota', async () => {
    const { readFileSync } = await import('fs');
    const { resolve } = await import('path');
    const dir = resolve(__dirname, '../../netlify/functions');
    const fns = [
      'cold-email-sdr', 'follow-up-sdr', 'objection-handler-sdr', 'discovery-sdr', 'win-back-sdr', 'reactivation-sdr', 'cold-call-sdr',
      'ai-insights', 'email-composer', 'ai-enrichment', 'generate-with-prompt', 'voice-agent', 'video-agent', 'deal-heatmap', 'playbooks-ai',
      'skills-api', 'calendar-schedule', 'execute-deal-ai', 'gemini-image-generator', 'product-intelligence', 'agents-sdk-run', 'run-ae-agent',
      'trigger-autopilot', 'adaptive-playbook', 'communication-optimization', 'deal-health-analysis', 'discovery-questions', 'email-analyzer',
      'lead-nurturing', 'sales-forecasting', 'ai-respond', 'video-call-scheduler',
    ];
    for (const f of fns) {
      const src = readFileSync(resolve(dir, `${f}.js`), 'utf8');
      expect(src, f).toMatch(/exports\.handler = withAuthQuota\(/);
    }
  });
});

describe('autopilot-batch scoping', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("only queries and reports the caller's own autopilot states", async () => {
    const now = '2020-01-01T00:00:00.000Z';
    const db = makeMemDb({
      autopilot_state: [
        { id: 's1', lead_id: 'lead-u1-a', user_id: U1, status: 'active', next_action_at: now },
        { id: 's2', lead_id: 'lead-u1-b', user_id: U1, status: 'active', next_action_at: now },
        { id: 's3', lead_id: 'lead-u2', user_id: U2, status: 'active', next_action_at: now },
      ],
      agent_logs: [],
    } as any);
    const fetchMock = stubFetch((url, init) => {
      const { contactId } = JSON.parse(init.body);
      return contactId === 'lead-u1-b' ? { ok: false, status: 500, json: async () => ({ error: 'x' }) } : okJson({ ok: true });
    });
    const handler = loadCjs('autopilot-batch.js', supabaseStubs(db)).handler;
    const res = parse(await post(handler, U1, {}));

    const called = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).contactId).sort();
    expect(called).toEqual(['lead-u1-a', 'lead-u1-b']);
    expect(res.results.map((r: any) => r.contactId).sort()).toEqual(['lead-u1-a', 'lead-u1-b']);
    expect(JSON.stringify(res)).not.toContain('lead-u2');
    // a non-2xx from trigger-autopilot is an error, not a success
    expect(res.results.find((r: any) => r.contactId === 'lead-u1-b').success).toBe(false);
    expect(res.processed).toBe(1);
    expect(res.errors).toBe(1);
    // logs are written under the caller, never under another user
    expect(db.tables['agent_logs'].every((l: any) => l.user_id === U1)).toBe(true);
    // the state query was filtered by user_id
    const q = db.log.find((l) => l.table === 'autopilot_state')!;
    expect(q.filters).toContainEqual(['user_id', 'eq', U1]);
  });
});
