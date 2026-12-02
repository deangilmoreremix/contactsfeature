import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';

// Netlify bundles these CommonJS files with esbuild; the package is "type": "module", so load them as CJS here.
const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');
const cache = new Map<string, any>();
const requireCjs = (file: string, stubs: Record<string, unknown> = {}): any => {
  const path = resolve(FUNCTIONS_DIR, file);
  if (!stubs && cache.has(path)) return cache.get(path);
  const module = { exports: {} as any };
  const localRequire = (id: string) => {
    if (id in stubs) return stubs[id];
    if (id.startsWith('./')) return requireCjs(id.endsWith('.js') ? id : `${id}.js`, stubs);
    throw new Error(`Unexpected require in test: ${id}`);
  };
  new Function('require', 'module', 'exports', '__dirname', readFileSync(path, 'utf8'))(
    localRequire, module, module.exports, dirname(path)
  );
  cache.set(path, module.exports);
  return module.exports;
};

const responses = requireCjs('_responses.js');
const openaiClient = requireCjs('_openaiClient.js');

const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const messageResponse = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'resp_1',
  status: 'completed',
  model: 'gpt-6.2-astra',
  output: [
    { type: 'reasoning', id: 'rs_1', summary: [] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] },
  ],
  ...extra,
});

describe('Responses API helper', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads text even when output[0] is a reasoning item', async () => {
    fetchMock.mockResolvedValue(okJson(messageResponse('hello')));
    const result = await responses.createResponse({ task: 'research', input: 'hi' });
    expect(result.text).toBe('hello');
  });

  it('sends a valid Responses API body (no temperature / max_tokens, effort from tier)', async () => {
    fetchMock.mockResolvedValue(okJson(messageResponse('x')));
    await responses.createResponse({ tier: 'thinking', instructions: 'be brief', input: 'hi', maxOutputTokens: 500 });
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(body.model).toBe(responses.TIERS.thinking.model);
    expect(body.reasoning.effort).toBe('high');
    expect(body.instructions).toBe('be brief');
    expect(body.max_output_tokens).toBe(500);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('max_tokens');
    expect(body.store).toBe(false);
  });

  it('maps tasks to tiers', () => {
    expect(responses.resolveTier('research').name).toBe('thinking');
    expect(responses.resolveTier('summary').name).toBe('fast');
    expect(responses.resolveTier('communication').name).toBe('default');
    expect(responses.resolveTier('analytics').name).toBe('pro');
  });

  it('sends json_schema format and parses the JSON result', async () => {
    fetchMock.mockResolvedValue(okJson(messageResponse('{"a":1}')));
    const result = await responses.createResponse({
      input: 'x',
      jsonSchema: { name: 'r', schema: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'], additionalProperties: false } },
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text.format).toMatchObject({ type: 'json_schema', name: 'r', strict: true });
    expect(result.json).toEqual({ a: 1 });
  });

  it('extracts url_citation annotations and function calls', async () => {
    fetchMock.mockResolvedValue(okJson({
      id: 'resp_2', status: 'completed', model: 'm',
      output: [
        { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' },
        { type: 'message', content: [{ type: 'output_text', text: 'see source', annotations: [
          { type: 'url_citation', url: 'https://a.com/x', title: 'A', start_index: 0, end_index: 3 },
        ] }] },
      ],
    }));
    const r = await responses.createResponse({ input: 'x' });
    expect(r.citations).toEqual([{ url: 'https://a.com/x', title: 'A', startIndex: 0, endIndex: 3 }]);
    expect(r.functionCalls).toEqual([{ callId: 'call_1', name: 'lookup', arguments: { q: 'x' } }]);
  });

  it('throws on incomplete responses instead of returning empty text', async () => {
    fetchMock.mockResolvedValue(okJson({ id: 'r', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }));
    await expect(responses.createResponse({ input: 'x' })).rejects.toThrow(/incomplete/i);
  });

  it('surfaces OpenAI API errors with status code', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: { message: 'bad effort' } }) });
    await expect(responses.createResponse({ input: 'x' })).rejects.toMatchObject({ message: 'AI provider error (400)', statusCode: 400, detail: 'bad effort' });
  });

  it('fails with a 402 NO_API_KEY error when no key is available (BYOK, no platform fallback)', async () => {
    delete process.env['OPENAI_API_KEY']; delete process.env['ALLOW_PLATFORM_KEY'];
    await expect(responses.createResponse({ input: 'x' })).rejects.toMatchObject({ statusCode: 402, code: 'NO_API_KEY', provider: 'openai' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('legacy SDR params (temperature, legacy model names) are translated, not forwarded', async () => {
    fetchMock.mockResolvedValue(okJson(messageResponse('draft')));
    const text = await openaiClient.createResponse({
      instructions: 's', input: 'u', model: 'gpt-5.2-thinking', temperature: 0.7, maxTokens: 1000,
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(text).toBe('draft');
    expect(body.model).toBe(responses.TIERS.thinking.model);
    expect(body).not.toHaveProperty('temperature');
    expect(body.max_output_tokens).toBeGreaterThan(1000);
  });
});

describe('ai-respond proxy validation', () => {
  beforeEach(() => { process.env['OPENAI_API_KEY'] = 'k'; process.env['ALLOW_PLATFORM_KEY'] = 'true'; });

  it('rejects unauthenticated requests', async () => {
    const { handler } = requireCjs('ai-respond.js', {
      './_auth': {
        withAuth: (fn: any) => async (event: any) => {
          const hasAuth = event.headers?.authorization?.startsWith('Bearer ');
          if (!hasAuth) return { statusCode: 401, body: '{}' };
          return fn(event, { id: 'u1' });
        },
        CORS_HEADERS: {},
        errorResponse: (statusCode: number, message: string) => ({ statusCode, body: JSON.stringify({ error: message }) }),
      },
    });
    const res = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ input: 'x' }) });
    expect(res.statusCode).toBe(401);
  });

  const authedHandler = () =>
    requireCjs('ai-respond.js', {
      './_supabaseClient': { supabase: { rpc: async () => ({ data: true, error: null }) } },
      './_auth': {
        withAuth: (fn: any) => (event: any) => fn(event, { id: 'u1' }),
        CORS_HEADERS: {},
        errorResponse: (statusCode: number, message: string) => ({ statusCode, body: JSON.stringify({ error: message }) }),
      },
    }).handler;
  const call = (body: unknown) =>
    authedHandler()({ httpMethod: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) });

  it('requires input', async () => {
    expect((await call({ task: 'research' })).statusCode).toBe(400);
  });

  it('rejects unknown tasks and bad function names', async () => {
    expect((await call({ input: 'x', task: 'hack' })).statusCode).toBe(400);
    expect((await call({ input: 'x', functions: [{ name: 'bad name!', description: '' }] })).statusCode).toBe(400);
  });

  it('builds web_search and function tools for OpenAI and returns the result', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(messageResponse('answer')));
    vi.stubGlobal('fetch', fetchMock);
    const res = await call({
      input: 'x', task: 'research', webSearch: { searchContextSize: 'high', allowedDomains: ['a.com'] },
      functions: [{ name: 'lookup', description: 'd', parameters: { type: 'object', properties: {}, additionalProperties: false } }],
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).text).toBe('answer');
    expect(body.tools[0]).toEqual({ type: 'web_search', search_context_size: 'high', filters: { allowed_domains: ['a.com'] } });
    expect(body.tools[1]).toMatchObject({ type: 'function', name: 'lookup' });
    vi.unstubAllGlobals();
  });

  it('never allows arbitrary tool types such as mcp', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(messageResponse('ok')));
    vi.stubGlobal('fetch', fetchMock);
    await call({ input: 'x', tools: [{ type: 'mcp', server_url: 'https://evil.example' }] });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
    vi.unstubAllGlobals();
  });
});

describe('strict schema normalization (required by OpenAI structured outputs)', () => {
  it('adds additionalProperties:false and requires every property, recursively', () => {
    const out = responses.strictifySchema({
      type: 'object',
      properties: {
        questions: { type: 'array', items: { type: 'object', properties: { q: { type: 'string' }, p: { type: 'string', enum: ['high', 'low'] } }, required: ['q'] } },
      },
      required: ['questions'],
    });
    expect(out.additionalProperties).toBe(false);
    expect(out.required).toEqual(['questions']);
    const item = out.properties.questions.items;
    expect(item.additionalProperties).toBe(false);
    expect(item.required).toEqual(['q', 'p']);
  });

  it('makes formerly-optional properties nullable so the model can answer "unknown"', () => {
    const out = responses.strictifySchema({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string', enum: ['x', 'y'] } },
      required: ['a'],
    });
    expect(out.properties.a.type).toBe('string');
    expect(out.properties.b.type).toEqual(['string', 'null']);
    expect(out.properties.b.enum).toEqual(['x', 'y', null]);
  });

  it('is applied to the request body when a jsonSchema is used', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(messageResponse('{"a":"1"}')));
    vi.stubGlobal('fetch', fetchMock);
    process.env['OPENAI_API_KEY'] = 'k'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    await responses.createResponse({ input: 'x', jsonSchema: { name: 'n', schema: { type: 'object', properties: { a: { type: 'string' } } } } });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text.format.schema.additionalProperties).toBe(false);
    expect(body.text.format.schema.required).toEqual(['a']);
    vi.unstubAllGlobals();
  });
});

