// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

const fakeClient = {
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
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
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('communication-strategy', () => {
  it('rejects unauthenticated requests', async () => {
    const { handler } = require(fnPath('communication-strategy.js'));
    const res = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    expect(res.statusCode).toBe(401);
  });

  it('requires a contact', async () => {
    const { handler } = require(fnPath('communication-strategy.js'));
    const res = await handler(authed({}));
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a normalized strategy', async () => {
    fetchMock.mockResolvedValue(
      openAiReply({
        summary: 'Warm lead',
        channels: [
          { channel: 'email', priority: 'high', reason: 'Has replied before' },
          { channel: 'phone', priority: 'bogus', reason: 'Follow up' },
          { notAChannel: true },
        ],
        cadence: 'Every 4 days',
        messagingAngles: ['ROI', 7, 'Speed'],
        nextSteps: ['Send follow-up'],
        risks: [],
      })
    );
    const { handler } = require(fnPath('communication-strategy.js'));
    const res = await handler(authed({ contact: { name: 'Ada', company: 'Analytical' } }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.channels).toHaveLength(2);
    expect(body.channels[1].priority).toBe('medium');
    expect(body.messagingAngles).toEqual(['ROI', 'Speed']);
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(sent.model).toBe('gpt-5.2');
    expect(sent.temperature).toBeUndefined();
  });

  it('errors on an incomplete strategy instead of inventing one', async () => {
    fetchMock.mockResolvedValue(openAiReply({ summary: 'x' }));
    const { handler } = require(fnPath('communication-strategy.js'));
    const res = await handler(authed({ contact: { name: 'Ada' } }));
    expect(res.statusCode).toBe(502);
  });
});
