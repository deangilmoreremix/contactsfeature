// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fn = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

beforeAll(() => {
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.SUPABASE_URL = 'http://127.0.0.1:1';
  process.env.SUPABASE_ANON_KEY = 'anon';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
});

describe('_responsesText', () => {
  it('skips a leading reasoning item and reads output_text', () => {
    const { getResponsesText } = require(fn('_responsesText.js'));
    const text = getResponsesText({
      output: [
        { type: 'reasoning', summary: [] },
        { type: 'message', content: [{ type: 'output_text', text: 'hello' }] },
      ],
    });
    expect(text).toBe('hello');
  });

  it('parses fenced JSON and throws on empty output', () => {
    const { getResponsesJson } = require(fn('_responsesText.js'));
    const data = { output_text: '```json\n{"a":1}\n```' };
    expect(getResponsesJson(data)).toEqual({ a: 1 });
    expect(() => getResponsesJson({ output: [] })).toThrow(/No text output/);
  });
});

describe('_streamingUtils', () => {
  it('exports createStreamingResponse (ai-insights and email-composer import it)', () => {
    const utils = require(fn('_streamingUtils.js'));
    expect(typeof utils.createStreamingResponse).toBe('function');
  });

  it('parseJsonResponse handles prose, fences and falls back', () => {
    const { parseJsonResponse } = require(fn('_streamingUtils.js'));
    expect(parseJsonResponse('Here you go: {"x":2} thanks')).toEqual({ x: 2 });
    expect(parseJsonResponse('```json\n{"x":3}\n```')).toEqual({ x: 3 });
    expect(parseJsonResponse('not json', { z: 1 })).toEqual({ z: 1 });
    expect(parseJsonResponse(undefined, { z: 2 })).toEqual({ z: 2 });
  });
});

describe('ai-proxy sanitizePayload', () => {
  it('forces GPT-5.2 models, strips temperature and caps tokens', () => {
    const { sanitizePayload } = require(fn('ai-proxy.js'));
    const out = sanitizePayload('chat', {
      model: 'gpt-4o',
      temperature: 0.9,
      max_tokens: 999999,
      stream: true,
      messages: [],
    });
    expect(out.model).toBe('gpt-5.2');
    expect(out.temperature).toBeUndefined();
    expect(out.stream).toBeUndefined();
    expect(out.max_tokens).toBeUndefined();
    expect(out.max_completion_tokens).toBe(4000);
  });

  it('uses max_output_tokens for the responses API and only allows web_search tools', () => {
    const { sanitizePayload } = require(fn('ai-proxy.js'));
    const out = sanitizePayload('responses', {
      model: 'gpt-5.2-thinking',
      input: 'x',
      tools: [
        { type: 'web_search' },
        { type: 'function', name: 'lookup_contact', parameters: {} },
        { type: 'function', name: 'bad name!' },
        { type: 'code_interpreter' },
        { type: 'mcp', server_url: 'https://evil.example' },
      ],
    });
    // The tier name is not an API model id: it is sent as gpt-5.2 with a reasoning effort.
    expect(out.model).toBe('gpt-5.2');
    expect(out.reasoning).toEqual({ effort: 'medium' });
    expect(out.max_output_tokens).toBe(2000);
    expect(out.tools).toEqual([
      { type: 'web_search' },
      { type: 'function', name: 'lookup_contact', parameters: {} },
    ]);
  });

  it('accepts chat-format function tools and caps how many are forwarded', () => {
    const { sanitizePayload } = require(fn('ai-proxy.js'));
    const many = Array.from({ length: 40 }, (_, i) => ({ type: 'function', function: { name: `t${i}` } }));
    const out = sanitizePayload('chat', { messages: [], tools: many });
    expect(out.tools).toHaveLength(25);
  });
});

describe('authentication', () => {
  const protectedFunctions = [
    'ai-proxy.js',
    'ai-insights.js',
    'email-composer.js',
    'email-analyzer.js',
    'communication-optimization.js',
    'deal-health-analysis.js',
    'discovery-questions.js',
    'sales-forecasting.js',
    'lead-nurturing.js',
    'adaptive-playbook.js',
  ];

  it.each(protectedFunctions)('%s rejects requests without a bearer token', async (file) => {
    const { handler } = require(fn(file));
    const res = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    expect(res.statusCode).toBe(401);
  });

  it.each(['run-ae-agent.js', 'get-autopilot-status.js', 'manage-sdr-thread.js'])(
    '%s rejects requests without a bearer token',
    async (file) => {
      const { handler } = require(fn(file));
      const res = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ contactId: 'x', leadId: 'x', action: 'cleanup' }) });
      expect(res.statusCode).toBe(401);
    }
  );

  it('answers CORS preflight without auth', async () => {
    const { handler } = require(fn('ai-proxy.js'));
    const res = await handler({ httpMethod: 'OPTIONS', headers: {} });
    expect(res.statusCode).toBe(200);
  });

  it('rejects non-POST methods', async () => {
    const { handler } = require(fn('ai-proxy.js'));
    const res = await handler({ httpMethod: 'GET', headers: {} });
    expect(res.statusCode).toBe(405);
  });
});
