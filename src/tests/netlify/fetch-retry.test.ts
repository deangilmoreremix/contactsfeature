// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const retry = require(path.resolve(process.cwd(), 'netlify/functions/_fetchWithRetry.js'));
const userKey = require(path.resolve(process.cwd(), 'netlify/functions/_userKey.js'));

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });

describe('fetchWithRetry timeouts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('retries a timed-out request by default', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(abortError()).mockResolvedValueOnce(ok({}));
    vi.stubGlobal('fetch', fetchMock);
    await retry.fetchWithRetry('https://x.test', {}, { maxRetries: 2, timeoutMs: 5, baseDelayMs: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not repeat a request that already used its timeout when retryOnTimeout is false', async () => {
    const fetchMock = vi.fn().mockRejectedValue(abortError());
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      retry.fetchWithRetry('https://x.test', {}, { maxRetries: 2, timeoutMs: 5, baseDelayMs: 1, retryOnTimeout: false })
    ).rejects.toThrow('Request timed out after 5ms');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('callOpenAI output budget', () => {
  let sent: Record<string, unknown> | undefined;

  const run = async (model: string, maxTokens: number | undefined, response: unknown) => {
    sent = undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        sent = JSON.parse(init.body);
        return ok(response);
      })
    );
    return userKey.runWithAi({ apiKey: 'sk-test', model }, () =>
      retry.callOpenAI([{ role: 'user', content: 'hi' }], { model, maxTokens })
    );
  };

  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('gives reasoning models headroom and caps their effort at low', async () => {
    await run('gpt-5.2-thinking', 2000, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    expect(sent).toMatchObject({ model: 'gpt-5.2', reasoning_effort: 'low', max_completion_tokens: 5000 });
  });

  it('leaves a no-reasoning tier at the plain floor with no effort override', async () => {
    await run('gpt-5.2-instant', 1000, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    expect(sent).toMatchObject({ model: 'gpt-5.2', reasoning_effort: 'none', max_completion_tokens: 2000 });
  });

  it('never exceeds the hard cap', async () => {
    await run('gpt-5.2-thinking', 20000, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    expect(sent).toMatchObject({ max_completion_tokens: 8000 });
  });

  it('refuses to return an answer the model cut off', async () => {
    await expect(run('gpt-5.2', 2000, { choices: [{ message: { content: '{"overview":' }, finish_reason: 'length' }] })).rejects.toThrow(
      'cut off'
    );
  });
});
