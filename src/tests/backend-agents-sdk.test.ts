// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import * as z from 'zod';

const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');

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

const USER = 'user-1';
const CONTACT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CONTACT_ID = '22222222-2222-4222-8222-222222222222';
const DEAL_ID = '33333333-3333-4333-8333-333333333333';

/** In-memory Supabase stand-in that records every filter and write, and honours user_id ownership. */
function makeDb() {
  const rows: Record<string, any[]> = {
    contacts: [{ id: CONTACT_ID, user_id: USER, name: 'Real Person', email: 'real@realco.test', company: 'Real Co', title: 'CTO', industry: 'saas' },
               { id: OTHER_CONTACT_ID, user_id: 'someone-else', name: 'Other', email: 'o@x.test', company: 'X' }],
    deals: [{ id: DEAL_ID, user_id: USER, contact_id: CONTACT_ID, name: 'Real Deal', value: 5000, stage: 'proposal' }],
    emails: [],
    user_api_keys: [], // BYOK key store (no saved keys)
  };
  const log = { filters: [] as Array<[string, string, unknown]>, inserts: [] as Array<[string, any]>, from: [] as string[] };
  const from = (table: string) => {
    log.from.push(table);
    const eqs: Array<[string, unknown]> = [];
    let pendingInsert: any = null;
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: unknown) => { eqs.push([col, val]); log.filters.push([table, col, val]); return chain; },
      insert: (row: any) => { pendingInsert = row; log.inserts.push([table, row]); rows[table].push({ id: `row-${rows[table].length + 1}`, ...row }); return chain; },
      maybeSingle: async () => {
        if (pendingInsert) return { data: { id: `row-${rows[table].length}` }, error: null };
        const hit = rows[table].find((r) => eqs.every(([c, v]) => r[c] === v));
        return { data: hit || null, error: null };
      },
    };
    return chain;
  };
  return { supabase: { from, rpc: async () => ({ data: true, error: null }) }, log, rows };
}

/** Fake SDK: just enough surface for the handler. run() invokes the scripted tool calls on the start agent. */
function makeFakeSdk(script: { calls?: Array<{ tool: string; args: any }>; final?: string; throws?: Error; handoffTo?: string } = {}) {
  class Agent {
    config: any;
    name: string; handoffs: any[]; tools: any[]; model: string; modelSettings: any; instructions: any;
    constructor(config: any) { this.config = config; Object.assign(this, { handoffs: [], tools: [] }, config); }
    static create(config: any) { return new Agent(config); }
  }
  const toolResults: any[] = [];
  const run = vi.fn(async (agent: any, _input: string, opts: any) => {
    if (script.throws) throw script.throws;
    const target = script.handoffTo ? agent.handoffs.find((h: any) => h.name === script.handoffTo) : agent;
    const newItems: any[] = [];
    if (script.handoffTo) newItems.push({ type: 'handoff_output_item', sourceAgent: agent, targetAgent: target, agent });
    for (const c of script.calls || []) {
      const t = target.tools.find((x: any) => x.name === c.tool);
      toolResults.push(await t.execute(c.args, undefined, {}));
      newItems.push({ type: 'tool_call_item', agent: target, rawItem: { name: c.tool } });
    }
    return {
      finalOutput: script.final ?? 'done', lastAgent: target, newItems,
      rawResponses: [{ usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }], _opts: opts,
    };
  });
  return {
    sdk: {
      Agent, run, tool: (cfg: any) => cfg, zod: z,
      setDefaultOpenAIKey: vi.fn(), setOpenAIAPI: vi.fn(), setTracingDisabled: vi.fn(),
    },
    toolResults,
  };
}

describe('agents-sdk-run (SDK mocked)', () => {
  const fetchMock = vi.fn();
  const getUser = vi.fn();
  let db: ReturnType<typeof makeDb>;
  let mod: any;
  const SAVED_ENV = { key: process.env['OPENAI_API_KEY'] };

  const load = () => {
    const stubs = {
      '@supabase/supabase-js': { createClient: () => db.supabase },
      './_supabaseClient': { supabase: db.supabase, getUserClient: () => ({ auth: { getUser } }) },
    };
    mod = loadCjs('agents-sdk-run.js', stubs, new Map());
    return mod;
  };
  const post = (body: unknown, headers: Record<string, string> = { authorization: 'Bearer good' }) =>
    mod.handler({ httpMethod: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const parse = (res: any) => JSON.parse(res.body);

  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'sk-server-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    process.env['SUPABASE_URL'] = 'http://localhost';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }); // GTM prompt lookups -> none
    getUser.mockReset();
    getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
    db = makeDb();
    load();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (SAVED_ENV.key === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = SAVED_ENV.key;
  });

  it('requires authentication and POST', async () => {
    expect((await post({ input: 'x' }, {})).statusCode).toBe(401);
    getUser.mockResolvedValue({ data: { user: null }, error: { message: 'bad' } });
    expect((await post({ input: 'x' }, { authorization: 'Bearer nope' })).statusCode).toBe(401);
    expect((await mod.handler({ httpMethod: 'GET', headers: {} })).statusCode).toBe(405);
    expect((await mod.handler({ httpMethod: 'OPTIONS', headers: {} })).statusCode).toBe(200);
  });

  describe('demo mode', () => {
    it('demo:true returns flagged demo output without OpenAI, SDK or database access', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      const res = await post({ demo: true, input: 'write an intro', agent: 'ae', contact: { name: 'Dana Demo', company: 'DemoCo' } });
      expect(res.statusCode).toBe(200);
      const out = parse(res);
      expect(out).toMatchObject({ success: true, demo: true, lastAgent: 'AE Agent' });
      expect(out.trace.demo).toBe(true);
      expect(out.drafts[0]).toMatchObject({ status: 'draft', saved: false });
      expect(sdk.run).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(db.log.from).toEqual([]);
    });

    it('a mock-flagged contact snapshot is also a demo request', async () => {
      const res = await post({ input: 'hi', contact: { name: 'M', isMockData: true } });
      expect(parse(res).demo).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a real request is never demo output', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      const out = parse(await post({ input: 'write an intro', contactId: CONTACT_ID }));
      expect(out.demo).toBeUndefined();
      expect(out.trace.demo).toBeUndefined();
      expect(sdk.run).toHaveBeenCalledTimes(1);
    });

    it('a failing real run returns an error, never demo output', async () => {
      const { sdk } = makeFakeSdk({ throws: new Error('OpenAI exploded') });
      mod.__test.setSdk(sdk);
      const res = await post({ input: 'x', contactId: CONTACT_ID });
      expect(res.statusCode).toBe(500);
      const out = parse(res);
      expect(out.error).not.toContain('OpenAI exploded'); // detail is logged, not echoed
      expect(out.demo).toBeUndefined();
    });
  });

  describe('validation', () => {
    it.each([
      [{}, 'input is required'],
      [{ input: '   ' }, 'input is required'],
      [{ input: 'x', contactId: 'not-a-uuid' }, 'contactId'],
      [{ input: 'x', dealId: '123' }, 'dealId'],
      [{ input: 'x', agent: 'hacker' }, 'agent must be'],
      [{ input: 'x', tier: 'gpt-9' }, 'tier must be'],
    ])('rejects %j', async (body, msg) => {
      mod.__test.setSdk(makeFakeSdk().sdk);
      const res = await post(body);
      expect(res.statusCode).toBe(400);
      expect(parse(res).error).toContain(msg);
    });

    it('rejects invalid JSON', async () => {
      expect((await post('{nope')).statusCode).toBe(400);
    });

    it('answers 402 NO_API_KEY when the user has no OpenAI key (BYOK) and never uses the platform key', async () => {
      delete process.env['OPENAI_API_KEY']; delete process.env['ALLOW_PLATFORM_KEY'];
      const res = await post({ input: 'x' });
      expect(res.statusCode).toBe(402);
      expect(parse(res)).toMatchObject({ code: 'NO_API_KEY', provider: 'openai' });
    });
  });

  describe('ownership', () => {
    it('404s for a contact that belongs to another user and never reaches the model', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      const res = await post({ input: 'x', contactId: OTHER_CONTACT_ID });
      expect(res.statusCode).toBe(404);
      expect(sdk.run).not.toHaveBeenCalled();
      expect(db.log.filters).toContainEqual(['contacts', 'user_id', USER]);
    });

    it('404s for a deal that is not the user\'s', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      db.rows['deals'][0].user_id = 'someone-else';
      const res = await post({ input: 'x', dealId: DEAL_ID });
      expect(res.statusCode).toBe(404);
      expect(sdk.run).not.toHaveBeenCalled();
    });
  });

  describe('agent graph and model settings', () => {
    it('triage hands off to six SDR specialists and the AE agent, with tier model + reasoning effort', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x', contactId: CONTACT_ID });
      const [triage, , opts] = sdk.run.mock.calls[0];
      expect(triage.name).toBe('Triage');
      expect(triage.handoffs.map((h: any) => h.name)).toEqual([
        'SDR Cold Email Specialist', 'SDR Follow-Up Specialist', 'SDR Objection Handler', 'SDR Discovery Specialist',
        'SDR Win-Back Specialist', 'SDR Reactivation Specialist', 'AE Agent',
      ]);
      const { TIERS } = loadCjs('_responses.js');
      expect(triage.model).toBe(TIERS.default.model);
      expect(triage.modelSettings.reasoning.effort).toBe(TIERS.default.effort);
      for (const h of triage.handoffs) {
        expect(h.model).toBe(TIERS.thinking.model);
        expect(h.modelSettings).toEqual({ reasoning: { effort: TIERS.thinking.effort }, store: false });
        expect(h.tools.map((t: any) => t.name).sort()).toEqual(['get_contact', 'get_deal', 'save_email_draft', 'schedule_meeting_proposal']);
        expect(h.handoffDescription).toBeTruthy();
      }
      expect(opts.maxTurns).toBe(8);
    });

    it('pro tier passes reasoning mode through modelSettings', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x', tier: 'pro' });
      const triage = sdk.run.mock.calls[0][0];
      expect(triage.handoffs[0].modelSettings.reasoning.mode).toBe('pro');
    });

    it.each([[99, 8], [3, 3], [0, 8], ['abc', 8], [undefined, 8]])('maxTurns %s is capped to %s', async (given, expected) => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x', maxTurns: given });
      expect(sdk.run.mock.calls[0][2].maxTurns).toBe(expected);
    });

    it('agent param starts the run at a specialist or the AE agent instead of triage', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x', agent: 'ae' });
      await post({ input: 'x', agent: 'win_back' });
      expect(sdk.run.mock.calls[0][0].name).toBe('AE Agent');
      expect(sdk.run.mock.calls[1][0].name).toBe('SDR Win-Back Specialist');
    });

    it('uses the Responses API with trace export disabled and never sets a process-wide key', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x' });
      expect(sdk.setDefaultOpenAIKey).not.toHaveBeenCalled();
      expect(sdk.setOpenAIAPI).toHaveBeenCalledWith('responses');
      expect(sdk.setTracingDisabled).toHaveBeenCalledWith(true);
      expect(sdk.run).toHaveBeenCalledTimes(1);
    });

    it('builds specialist instructions from the shared SDR prompt, AE prompt and tool rules', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x', contactId: CONTACT_ID });
      const triage = sdk.run.mock.calls[0][0];
      const cold = triage.handoffs[0];
      const coldText = await cold.instructions();
      expect(coldText).toContain("SmartCRM's SDR agent");
      expect(coldText).toContain('Cold Email SDR');
      expect(coldText).toContain('Real Co');
      expect(coldText).toContain('NEVER send');
      const aeText = await triage.handoffs[6].instructions();
      expect(aeText).toContain('Account Executive (AE) agent');
      expect(aeText).toContain('schedule_meeting_proposal');
    });
  });

  describe('tools', () => {
    it('save_email_draft writes status "draft" only, scoped to the user, and never sends', async () => {
      const { sdk, toolResults } = makeFakeSdk({ calls: [{ tool: 'save_email_draft', args: { contactId: CONTACT_ID, subject: 'Hello', body: 'Body text' } }] });
      mod.__test.setSdk(sdk);
      const out = parse(await post({ input: 'x', contactId: CONTACT_ID, agent: 'cold_email' }));
      expect(db.log.inserts).toHaveLength(1);
      const [table, row] = db.log.inserts[0];
      expect(table).toBe('emails');
      expect(row).toMatchObject({ status: 'draft', user_id: USER, contact_id: CONTACT_ID, subject: 'Hello', to_email: 'real@realco.test', is_inbound: false });
      expect(row.status).not.toMatch(/sent|queued/);
      expect(toolResults[0]).toMatchObject({ success: true, status: 'draft' });
      expect(out.drafts).toEqual([{ id: expect.any(String), contactId: CONTACT_ID, subject: 'Hello', status: 'draft' }]);
      // no email provider / network was touched
      expect(fetchMock.mock.calls.every((c) => !/send|resend|sendgrid|mail/i.test(String(c[0])))).toBe(true);
    });

    it('save_email_draft refuses another user\'s contact and writes nothing', async () => {
      const { sdk, toolResults } = makeFakeSdk({ calls: [{ tool: 'save_email_draft', args: { contactId: OTHER_CONTACT_ID, subject: 'S', body: 'B' } }] });
      mod.__test.setSdk(sdk);
      const out = parse(await post({ input: 'x', agent: 'cold_email' }));
      expect(toolResults[0]).toEqual({ error: 'Contact not found' });
      expect(db.log.inserts).toEqual([]);
      expect(out.drafts).toEqual([]);
      expect(out.trace.toolCalls[0]).toMatchObject({ tool: 'save_email_draft', ok: false });
    });

    it('get_contact / get_deal only return rows owned by the user and omit internal fields', async () => {
      const { sdk, toolResults } = makeFakeSdk({ calls: [
        { tool: 'get_contact', args: { contactId: CONTACT_ID } },
        { tool: 'get_contact', args: { contactId: OTHER_CONTACT_ID } },
        { tool: 'get_deal', args: { dealId: DEAL_ID } },
        { tool: 'get_deal', args: { dealId: 'bad' } },
      ] });
      mod.__test.setSdk(sdk);
      await post({ input: 'x', agent: 'ae' });
      expect(toolResults[0].contact).toMatchObject({ id: CONTACT_ID, name: 'Real Person', company: 'Real Co' });
      expect(toolResults[0].contact.user_id).toBeUndefined();
      expect(toolResults[1]).toEqual({ error: 'Contact not found' });
      expect(toolResults[2].deal).toMatchObject({ id: DEAL_ID, name: 'Real Deal', stage: 'proposal' });
      expect(toolResults[2].deal.user_id).toBeUndefined();
      expect(toolResults[3]).toEqual({ error: 'dealId must be a valid UUID' });
      for (const [, col, val] of db.log.filters.filter((f) => f[1] === 'user_id')) expect(val).toBe(USER);
    });

    it('schedule_meeting_proposal returns weekday proposals only and writes nothing', async () => {
      const { sdk, toolResults } = makeFakeSdk({ calls: [{ tool: 'schedule_meeting_proposal', args: { contactId: CONTACT_ID, meetingType: 'demo', durationMinutes: 45 } }] });
      mod.__test.setSdk(sdk);
      await post({ input: 'x', agent: 'ae' });
      const r = toolResults[0];
      expect(r.proposedTimes).toHaveLength(3);
      for (const t of r.proposedTimes) {
        const start = new Date(t.start);
        expect([0, 6]).not.toContain(start.getUTCDay());
        expect(start.getTime()).toBeGreaterThan(Date.now());
        expect(new Date(t.end).getTime() - start.getTime()).toBe(45 * 60000);
      }
      expect(r.note).toContain('Nothing has been booked');
      expect(db.log.inserts).toEqual([]);
    });

    it('schedule_meeting_proposal refuses a contact the user does not own', async () => {
      const { sdk, toolResults } = makeFakeSdk({ calls: [{ tool: 'schedule_meeting_proposal', args: { contactId: OTHER_CONTACT_ID, meetingType: 'call' } }] });
      mod.__test.setSdk(sdk);
      await post({ input: 'x', agent: 'ae' });
      expect(toolResults[0]).toEqual({ error: 'Contact not found' });
    });

    it('no tool can send email: only the four read/draft/propose tools exist', async () => {
      const { sdk } = makeFakeSdk();
      mod.__test.setSdk(sdk);
      await post({ input: 'x' });
      const names = new Set(sdk.run.mock.calls[0][0].handoffs.flatMap((h: any) => h.tools.map((t: any) => t.name)));
      expect([...names].sort()).toEqual(['get_contact', 'get_deal', 'save_email_draft', 'schedule_meeting_proposal']);
    });
  });

  describe('response and errors', () => {
    it('returns { finalOutput, lastAgent, drafts, trace } with handoffs, tool calls and usage', async () => {
      const { sdk } = makeFakeSdk({
        handoffTo: 'SDR Cold Email Specialist',
        calls: [{ tool: 'save_email_draft', args: { contactId: CONTACT_ID, subject: 'S', body: 'B' } }],
        final: 'Draft saved for review.',
      });
      mod.__test.setSdk(sdk);
      const res = await post({ input: 'intro email', contactId: CONTACT_ID });
      expect(res.statusCode).toBe(200);
      const out = parse(res);
      expect(out).toMatchObject({ success: true, finalOutput: 'Draft saved for review.', lastAgent: 'SDR Cold Email Specialist', maxTurns: 8, tier: 'thinking' });
      expect(out.drafts).toHaveLength(1);
      expect(out.trace.handoffs).toEqual([{ from: 'Triage', to: 'SDR Cold Email Specialist' }]);
      expect(out.trace.toolCalls).toEqual([{ agent: 'SDR Cold Email Specialist', tool: 'save_email_draft', ok: true }]);
      expect(out.trace.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
      expect(out.trace.agents).toEqual(expect.arrayContaining(['Triage', 'SDR Cold Email Specialist']));
      expect(out.model).toBeTruthy();
    });

    it('maps MaxTurnsExceededError to 422', async () => {
      const err = Object.assign(new Error('Max turns (8) exceeded'), { name: 'MaxTurnsExceededError' });
      mod.__test.setSdk(makeFakeSdk({ throws: err }).sdk);
      const res = await post({ input: 'x' });
      expect(res.statusCode).toBe(422);
      expect(parse(res).error).toContain('8 turns');
    });

    it('never exposes the API key in responses', async () => {
      mod.__test.setSdk(makeFakeSdk({ throws: new Error('boom') }).sdk);
      const res = await post({ input: 'x' });
      expect(res.body).not.toContain('sk-server-key');
    });
  });
});

describe('agents-sdk-run (real SDK, no network)', () => {
  const fetchMock = vi.fn();
  const getUser = vi.fn();
  let db: ReturnType<typeof makeDb>;
  let mod: any;

  const responsesPayload = (output: any[]) => new Response(
    JSON.stringify({ id: `resp_${Math.random().toString(36).slice(2)}`, object: 'response', created_at: 0, status: 'completed', model: 'm', output, usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
  const call = (id: string, name: string, args: object) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: JSON.stringify(args), status: 'completed' });
  const msg = (text: string) => ({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });

  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'sk-server-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    process.env['SUPABASE_URL'] = 'http://localhost';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    getUser.mockReset();
    getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
    db = makeDb();
    const stubs = {
      '@supabase/supabase-js': { createClient: () => db.supabase },
      './_supabaseClient': { supabase: db.supabase, getUserClient: () => ({ auth: { getUser } }) },
    };
    mod = loadCjs('agents-sdk-run.js', stubs, new Map());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('builds a valid agent graph with the installed @openai/agents package', async () => {
    const agents = await import('@openai/agents');
    const seen: any[] = [];
    // Intercept run() to inspect the real Agent/tool objects without calling the model.
    // The handler runs agents through a per-request Runner (BYOK model provider), so intercept Runner.run().
    class FakeRunner { async run(agent: any, input: string, opts: any) { seen.push({ agent, input, opts }); return { finalOutput: 'ok', lastAgent: agent, newItems: [], rawResponses: [] }; } }
    mod.__test.setSdk({ ...agents, Runner: FakeRunner }, z);
    const res = await mod.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify({ input: 'hello', contactId: CONTACT_ID, maxTurns: 50 }) });
    expect(res.statusCode).toBe(200);
    const { agent, opts } = seen[0];
    expect(agent).toBeInstanceOf(agents.Agent);
    expect(agent.handoffs).toHaveLength(7);
    expect(opts.maxTurns).toBe(8);
    const cold = agent.handoffs[0];
    expect(cold.tools.map((t: any) => t.name)).toContain('save_email_draft');
    const draftTool = cold.tools.find((t: any) => t.name === 'save_email_draft');
    expect(draftTool.parameters.required).toEqual(expect.arrayContaining(['contactId', 'subject', 'body']));
  });

  it('runs triage -> specialist -> save_email_draft end to end against a mocked Responses API', async () => {
    mod.__test.setSdk(await import('@openai/agents'), z);
    const queue: any[] = [];
    fetchMock.mockImplementation(async (url: string, init: any) => {
      if (!String(url).includes('api.openai.com')) return { ok: false, status: 404, json: async () => ({}) }; // GTM lookups
      const body = JSON.parse(init.body);
      requests.push({ url: String(url), headers: init.headers, body });
      return queue.shift();
    });
    const requests: Array<{ url: string; headers: any; body: any }> = [];
    queue.push(responsesPayload([call('c1', 'transfer_to_SDR_Cold_Email_Specialist', {})]));
    queue.push(responsesPayload([call('c2', 'save_email_draft', { contactId: CONTACT_ID, subject: 'Quick idea', body: 'Hi Real, ...' })]));
    queue.push(responsesPayload([msg('Saved a draft for review.')]));

    const res = await mod.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify({ input: 'Write a cold email', contactId: CONTACT_ID }) });
    expect(res.statusCode, res.body).toBe(200);
    const out = JSON.parse(res.body);
    expect(out.finalOutput).toBe('Saved a draft for review.');
    expect(out.lastAgent).toBe('SDR Cold Email Specialist');
    expect(out.drafts).toHaveLength(1);
    expect(out.trace.handoffs).toEqual([{ from: 'Triage', to: 'SDR Cold Email Specialist' }]);
    expect(out.trace.toolCalls).toEqual([{ agent: 'SDR Cold Email Specialist', tool: 'save_email_draft', ok: true }]);

    // Every model call used the Responses API, the tier model + effort, the server key, and store:false.
    const { TIERS } = loadCjs('_responses.js');
    expect(requests).toHaveLength(3);
    for (const r of requests) expect(r.url).toMatch(/\/v1\/responses$/);
    expect(requests[0].body.model).toBe(TIERS.default.model);
    expect(requests[1].body.model).toBe(TIERS.thinking.model);
    expect(requests[1].body.reasoning).toMatchObject({ effort: TIERS.thinking.effort });
    expect(requests[0].body.store).toBe(false);
    const auth = (requests[0].headers.get ? requests[0].headers.get('authorization') : requests[0].headers.authorization || requests[0].headers.Authorization);
    expect(auth).toBe('Bearer sk-server-key');
    expect(db.log.inserts.map(([t, r]) => [t, r.status])).toEqual([['emails', 'draft']]);
  });

  it('stops at maxTurns instead of looping forever', async () => {
    mod.__test.setSdk(await import('@openai/agents'), z);
    fetchMock.mockImplementation(async (url: string) => {
      if (!String(url).includes('api.openai.com')) return { ok: false, status: 404, json: async () => ({}) };
      return responsesPayload([call(`c${Math.random()}`, 'get_contact', { contactId: CONTACT_ID })]);
    });
    const res = await mod.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify({ input: 'loop', agent: 'ae', maxTurns: 2 }) });
    expect(res.statusCode).toBe(422);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('api.openai.com')).length).toBeLessThanOrEqual(3);
  });
});
