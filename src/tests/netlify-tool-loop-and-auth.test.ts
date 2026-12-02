import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';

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

const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const message = (text: string) => ({
  id: 'resp_final', status: 'completed', model: 'm',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
});
const toolCall = (id: string, name: string, args: object) => ({
  id: `resp_${id}`, status: 'completed', model: 'm',
  output: [
    { type: 'reasoning', id: `rs_${id}`, summary: [] },
    { type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: JSON.stringify(args) },
  ],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
});

describe('runToolLoop', () => {
  const fetchMock = vi.fn();
  let responses: any;
  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    responses = loadCjs('_responses.js');
  });
  afterEach(() => vi.unstubAllGlobals());

  const bodyOf = (i: number) => JSON.parse(fetchMock.mock.calls[i][1].body);

  it('executes function calls, replays full input and returns the final text', async () => {
    fetchMock
      .mockResolvedValueOnce(okJson(toolCall('call_1', 'lookup', { q: 'acme' })))
      .mockResolvedValueOnce(okJson(message('done')));
    const handler = vi.fn(async (args: any) => ({ found: args.q }));

    const result = await responses.runToolLoop({
      tier: 'ae', instructions: 'sys', input: 'go',
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }],
      handlers: { lookup: handler },
    });

    expect(result.text).toBe('done');
    expect(result.turns).toBe(2);
    expect(handler).toHaveBeenCalledWith({ q: 'acme' }, { callId: 'call_1', turn: 1 });
    expect(result.toolCalls[0]).toMatchObject({ name: 'lookup', output: { found: 'acme' } });

    const second = bodyOf(1);
    expect(second.previous_response_id).toBeUndefined();
    expect(second.store).toBe(false);
    expect(second.input[0]).toEqual({ role: 'user', content: 'go' });
    expect(second.input.some((i: any) => i.type === 'function_call' && i.call_id === 'call_1')).toBe(true);
    expect(second.input.at(-1)).toEqual({ type: 'function_call_output', call_id: 'call_1', output: JSON.stringify({ found: 'acme' }) });
    expect(second).not.toHaveProperty('temperature');
  });

  it('chains with previous_response_id when requested', async () => {
    fetchMock
      .mockResolvedValueOnce(okJson(toolCall('call_9', 'lookup', {})))
      .mockResolvedValueOnce(okJson(message('ok')));
    await responses.runToolLoop({
      input: 'go', usePreviousResponseId: true,
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }],
      handlers: { lookup: async () => 'x' },
    });
    const second = bodyOf(1);
    expect(second.previous_response_id).toBe('resp_call_9');
    expect(second.store).toBe(true);
    expect(second.input).toEqual([{ type: 'function_call_output', call_id: 'call_9', output: 'x' }]);
  });

  it('feeds handler errors and unknown tools back to the model instead of aborting', async () => {
    fetchMock
      .mockResolvedValueOnce(okJson({
        ...toolCall('c1', 'boom', {}),
        output: [
          { type: 'function_call', call_id: 'c1', name: 'boom', arguments: '{}' },
          { type: 'function_call', call_id: 'c2', name: 'missing', arguments: '{}' },
        ],
      }))
      .mockResolvedValueOnce(okJson(message('recovered')));
    const result = await responses.runToolLoop({
      input: 'go',
      tools: [{ type: 'function', name: 'boom', parameters: { type: 'object', properties: {} } }],
      handlers: { boom: async () => { throw new Error('db down'); } },
    });
    expect(result.text).toBe('recovered');
    const outputs = bodyOf(1).input.filter((i: any) => i.type === 'function_call_output');
    expect(JSON.parse(outputs[0].output)).toEqual({ error: 'db down' });
    expect(JSON.parse(outputs[1].output)).toEqual({ error: 'Unknown tool: missing' });
  });

  it('stops after maxTurns: last turn is sent with tool_choice none, then throws 502', async () => {
    fetchMock.mockResolvedValue(okJson(toolCall('loop', 'lookup', {})));
    const handler = vi.fn(async () => 'x');
    await expect(responses.runToolLoop({
      input: 'go', maxTurns: 3,
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }],
      handlers: { lookup: handler },
    })).rejects.toMatchObject({ statusCode: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(bodyOf(2).tool_choice).toBe('none');
    expect(bodyOf(0).tool_choice).toBeUndefined();
  });

  it('accepts chat-style tool definitions and returns parsed JSON for structured output', async () => {
    fetchMock.mockResolvedValue(okJson(message('{"a":1}')));
    const result = await responses.runToolLoop({
      input: 'go',
      tools: [{ type: 'function', function: { name: 'f', description: 'd', parameters: { type: 'object', properties: {} } } }],
      handlers: {},
      jsonSchema: { name: 'r', schema: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] } },
    });
    expect(result.json).toEqual({ a: 1 });
    expect(bodyOf(0).tools[0]).toMatchObject({ type: 'function', name: 'f' });
    expect(bodyOf(0).text.format.type).toBe('json_schema');
  });
});

describe('Netlify functions require authentication', () => {
  const fetchMock = vi.fn();
  const getUser = vi.fn();
  const supabaseStub = {
    from: () => ({ insert: async () => ({}), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
    rpc: async () => ({ data: true, error: null }),
  };
  const stubs = {
    '@supabase/supabase-js': { createClient: () => supabaseStub },
    './_supabaseClient': { supabase: supabaseStub, getUserClient: () => ({ auth: { getUser } }) },
  };

  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    process.env['SUPABASE_URL'] = 'http://localhost';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    getUser.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  const FUNCTIONS = [
    'discovery-questions', 'communication-optimization', 'deal-health-analysis', 'email-analyzer',
    'lead-nurturing', 'sales-forecasting', 'adaptive-playbook',
    'run-ae-agent', 'manage-sdr-thread', 'get-autopilot-status',
  ];

  for (const name of FUNCTIONS) {
    it(`${name}: no Authorization header -> 401 and no OpenAI call`, async () => {
      const { handler } = loadCjs(`${name}.js`, stubs, new Map());
      const res = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ contactId: 'x', deal: { id: 'd' }, contact: { id: 'c' } }) });
      expect(res.statusCode).toBe(401);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it(`${name}: invalid token -> 401 and no OpenAI call`, async () => {
      getUser.mockResolvedValue({ data: { user: null }, error: { message: 'bad jwt' } });
      const { handler } = loadCjs(`${name}.js`, stubs, new Map());
      const res = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' });
      expect(res.statusCode).toBe(401);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }

  it('answers CORS preflight without auth and rejects GET', async () => {
    const { handler } = loadCjs('email-analyzer.js', stubs, new Map());
    expect((await handler({ httpMethod: 'OPTIONS', headers: {} })).statusCode).toBe(200);
    expect((await handler({ httpMethod: 'GET', headers: {} })).statusCode).toBe(405);
  });

  it('a valid token reaches the handler', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    const { handler } = loadCjs('manage-sdr-thread.js', stubs, new Map());
    const res = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify({ action: 'bogus' }) });
    expect(res.statusCode).toBe(400);
  });

  it('the public inbound webhook fails closed without a valid secret and never calls OpenAI', async () => {
    delete process.env['INBOUND_EMAIL_WEBHOOK_SECRET'];
    delete process.env['AGENTMAIL_WEBHOOK_SECRET'];
    const { handler } = loadCjs('inbound-email-webhook.js', stubs, new Map());
    const event = { httpMethod: 'POST', headers: {}, body: JSON.stringify({ from: 'a@b.co' }) };
    expect((await handler(event)).statusCode).toBe(401);

    process.env['INBOUND_EMAIL_WEBHOOK_SECRET'] = 's3cret';
    expect((await handler({ ...event, headers: { 'x-webhook-secret': 'wrong' } })).statusCode).toBe(401);
    expect((await handler({ ...event, headers: { 'x-webhook-secret': 's3cret' } })).statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    delete process.env['INBOUND_EMAIL_WEBHOOK_SECRET'];
  });
});

describe('legacy .cjs entrypoints', () => {
  it('re-export the canonical .js handlers', () => {
    const supabaseStub = { from: () => ({}) };
    const stubs = {
      '@supabase/supabase-js': { createClient: () => supabaseStub },
      './_supabaseClient': { supabase: supabaseStub, getUserClient: () => ({}) },
    };
    for (const n of ['cold-email-sdr', 'discovery-sdr', 'follow-up-sdr', 'objection-handler-sdr', 'reactivation-sdr', 'win-back-sdr']) {
      const js = loadCjs(`${n}.js`, stubs, new Map());
      const cjsSource = readFileSync(resolve(FUNCTIONS_DIR, `${n}.cjs`), 'utf8');
      expect(cjsSource).toContain(`require('./${n}.js')`);
      expect(typeof js.handler).toBe('function');
    }
  });
});
