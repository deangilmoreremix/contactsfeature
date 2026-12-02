// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as z from 'zod';
import { loadCjs, makeKeyStore, okJson, textResponse, authHeader, event, SECRET, UA, UB } from './byok-netlify-helpers';
import { makeMemDb, supabaseStubs, stubFetch, post, parse } from './security-netlify-helpers';

// lib/ (TypeScript) reads keys through lib/core/supabaseClient: point it at a swappable fake.
const holder = vi.hoisted(() => ({ supabase: null as any }));
vi.mock('../../lib/core/supabaseClient', () => ({ get supabase() { return holder.supabase; } }));

const KEY_A = 'sk-user-a-ABCDEFGHIJKLMNOPQRSTUV';
const KEY_B = 'sk-user-b-ABCDEFGHIJKLMNOPQRSTUV';
const EL_A = 'xi-user-a-ABCDEFGHIJKLMNOPQRSTUV';
const PLATFORM = 'sk-platform-must-not-be-used-0000';

const encrypt = (plain: string) => loadCjs('_userKeys.js', makeKeyStore().stubs).encryptKey(plain);
const keyRow = (userId: string, provider: string, plain: string) => ({ user_id: userId, provider, encrypted_key: encrypt(plain), key_hint: plain.slice(-4), updated_at: 't' });

beforeEach(() => {
  process.env['API_KEY_ENCRYPTION_SECRET'] = SECRET;
  process.env['OPENAI_API_KEY'] = PLATFORM;
  delete process.env['ALLOW_PLATFORM_KEY'];
  delete process.env['AI_QUOTA_ENABLED'];
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ['API_KEY_ENCRYPTION_SECRET', 'OPENAI_API_KEY', 'ALLOW_PLATFORM_KEY', 'AI_QUOTA_ENABLED', 'ELEVENLABS_DEFAULT_VOICE_ID', 'ELEVENLABS_MODEL']) delete process.env[k];
});

describe('createResponse / createRawResponse / runToolLoop use the calling user\'s key', () => {
  const setup = (rows: any[]) => {
    const store = makeKeyStore(rows);
    const responses = loadCjs('_responses.js', store.stubs);
    const fetchMock = vi.fn(async (_u: string, _i: any) => textResponse('ok'));
    vi.stubGlobal('fetch', fetchMock);
    return { store, responses, fetchMock };
  };

  it('sends the saved key of the given user as the Authorization header (per user, never the platform key)', async () => {
    const { responses, fetchMock } = setup([keyRow(UA, 'openai', KEY_A), keyRow(UB, 'openai', KEY_B)]);
    await responses.createResponse({ userId: UA, input: 'x' });
    await responses.createRawResponse({ userId: UB, input: 'x' });
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe(`Bearer ${KEY_A}`);
    expect(authHeader(fetchMock.mock.calls[1][1])).toBe(`Bearer ${KEY_B}`);
    expect(fetchMock.mock.calls.map((c) => authHeader(c[1])).join()).not.toContain(PLATFORM);
  });

  it('an explicit apiKey wins; runToolLoop resolves the key on every turn', async () => {
    const { responses, fetchMock } = setup([keyRow(UA, 'openai', KEY_A)]);
    await responses.createResponse({ apiKey: 'sk-explicit', input: 'x' });
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe('Bearer sk-explicit');
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(okJson({ id: 'r1', status: 'completed', output: [{ type: 'function_call', call_id: 'c1', name: 't', arguments: '{}' }] }))
      .mockResolvedValueOnce(textResponse('done'));
    const out = await responses.runToolLoop({ userId: UA, input: 'go', tools: [{ type: 'function', name: 't', parameters: {} }], handlers: { t: () => ({ ok: 1 }) } });
    expect(out.text).toBe('done');
    expect(fetchMock.mock.calls.map((c) => authHeader(c[1]))).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
  });

  it('throws NoApiKeyError (402 NO_API_KEY, provider openai) without a key and makes no network call', async () => {
    const { responses, fetchMock } = setup([]);
    await expect(responses.createResponse({ userId: UA, input: 'x' })).rejects.toMatchObject({ statusCode: 402, code: 'NO_API_KEY', provider: 'openai' });
    await expect(responses.createRawResponse({ input: 'x' })).rejects.toMatchObject({ code: 'NO_API_KEY' }); // neither userId nor apiKey
    await expect(responses.runToolLoop({ input: 'x', handlers: {} })).rejects.toMatchObject({ code: 'NO_API_KEY' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the platform key is only used with ALLOW_PLATFORM_KEY === "true"', async () => {
    const { responses, fetchMock } = setup([]);
    process.env['ALLOW_PLATFORM_KEY'] = 'yes';
    await expect(responses.createResponse({ input: 'x' })).rejects.toMatchObject({ code: 'NO_API_KEY' });
    process.env['ALLOW_PLATFORM_KEY'] = 'true';
    await responses.createResponse({ input: 'x' });
    await responses.createResponse({ userId: UA, input: 'x' }); // user without a key falls back only in this dev mode
    expect(fetchMock.mock.calls.map((c) => authHeader(c[1]))).toEqual([`Bearer ${PLATFORM}`, `Bearer ${PLATFORM}`]);
    process.env['OPENAI_API_KEY'] = '';
    await expect(responses.createResponse({ input: 'x' })).rejects.toMatchObject({ code: 'NO_API_KEY' });
  });

  it('_openaiClient (createResponse + streaming) and _fetchWithRetry.callOpenAI resolve the same user key', async () => {
    const { store, fetchMock } = setup([keyRow(UA, 'openai', KEY_A)]);
    const client = loadCjs('_openaiClient.js', store.stubs);
    const retry = loadCjs('_fetchWithRetry.js', store.stubs);
    expect(await client.createResponse({ userId: UA, input: 'x', maxTokens: 10 })).toBe('ok');
    expect(await retry.callOpenAI('hi', { userId: UA, maxRetries: 0 })).toBe('ok');
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, body: (async function* () { yield new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"a"}\n\ndata: {"type":"response.completed","response":{"output_text":"a"}}\n\n'); })() });
    const chunks: any[] = [];
    for await (const c of client.createStreamingResponse({ userId: UA, input: 'x' })) chunks.push(c);
    expect(chunks.at(-1)).toMatchObject({ type: 'complete', content: 'a' });
    expect(fetchMock.mock.calls.map((c) => authHeader(c[1]))).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
    await expect(client.createResponse({ userId: UB, input: 'x' })).rejects.toMatchObject({ code: 'NO_API_KEY' });
    await expect((async () => { for await (const _ of client.createStreamingResponse({ userId: UB, input: 'x' })) { /* drain */ } })()).rejects.toMatchObject({ code: 'NO_API_KEY' });
  });
});

describe('provider error mapping (_errors.aiError)', () => {
  const errors = () => loadCjs('_errors.js', makeKeyStore().stubs);
  const upstream = (statusCode: number, upstreamCode?: string) => Object.assign(new Error(`AI provider error (${statusCode})`), { statusCode, provider: 'openai', upstreamCode });

  it('missing key -> 402 NO_API_KEY with provider', () => {
    const res = errors().aiError('f', Object.assign(new Error('x'), { code: 'NO_API_KEY', statusCode: 402, provider: 'openai' }));
    expect(res.statusCode).toBe(402);
    expect(JSON.parse(res.body)).toEqual({ error: 'Add your OpenAI API key in Settings to use this feature.', code: 'NO_API_KEY', provider: 'openai' });
  });

  it('OpenAI 401 -> 402 INVALID_API_KEY; insufficient_quota -> 402 PROVIDER_QUOTA; other 429 stays 429; other 4xx -> 502', () => {
    const e = errors();
    expect(JSON.parse(e.aiError('f', upstream(401)).body)).toEqual({ error: 'Your OpenAI API key was rejected. Update it in Settings.', code: 'INVALID_API_KEY', provider: 'openai' });
    expect(e.aiError('f', upstream(401)).statusCode).toBe(402);
    const q = e.aiError('f', upstream(429, 'insufficient_quota'));
    expect(q.statusCode).toBe(402);
    expect(JSON.parse(q.body)).toEqual({ error: 'Your OpenAI account has no remaining quota.', code: 'PROVIDER_QUOTA', provider: 'openai' });
    expect(e.aiError('f', upstream(429, 'rate_limit_exceeded')).statusCode).toBe(429);
    expect(e.aiError('f', upstream(400)).statusCode).toBe(502);
    expect(e.failure('f', upstream(401)).statusCode).toBe(402); // `failure` and `serverError` benefit too
    expect(e.serverError('f', upstream(401)).statusCode).toBe(402);
  });

  it('end to end: a real 401 from OpenAI reaches ai-respond as HTTP 402 INVALID_API_KEY (raw message never echoed)', async () => {
    const store = makeKeyStore([keyRow(UA, 'openai', KEY_A)]);
    const handler = loadCjs('ai-respond.js', store.stubs).handler;
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ error: { message: `Incorrect API key provided: ${KEY_A}`, code: 'invalid_api_key' } }, 401)));
    const res = await handler(event(UA, { input: 'hello' }));
    expect(res.statusCode).toBe(402);
    expect(JSON.parse(res.body)).toMatchObject({ code: 'INVALID_API_KEY', provider: 'openai' });
    expect(res.body).not.toContain(KEY_A);
  });

  it('a handler that swallows the failure into its own 500 still answers 402 (request context)', async () => {
    const store = makeKeyStore([keyRow(UA, 'openai', KEY_A)]);
    const cache = new Map<string, any>(); // one module graph, like a real Netlify bundle (shared request context)
    const { withAuthQuota } = loadCjs('_quota.js', store.stubs, cache);
    const responses = loadCjs('_responses.js', store.stubs, cache);
    const handler = withAuthQuota(async (_e: any, user: any) => {
      try { await responses.createResponse({ userId: user.id, input: 'x' }); return { statusCode: 200, body: '{}' }; } catch { return { statusCode: 500, body: '{"error":"generic"}' }; }
    });
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ error: { code: 'insufficient_quota' } }, 429)));
    const res = await handler(event(UA, {}));
    expect(res.statusCode).toBe(402);
    expect(JSON.parse(res.body)).toMatchObject({ code: 'PROVIDER_QUOTA', provider: 'openai' });
  });
});

describe('pre-flight on AI endpoints (withAuthQuota) and optional quota', () => {
  it('ai-respond answers 402 NO_API_KEY before any provider call or quota spend', async () => {
    process.env['AI_QUOTA_ENABLED'] = 'true';
    const store = makeKeyStore([]);
    const handler = loadCjs('ai-respond.js', store.stubs).handler;
    const fetchMock = vi.fn(async () => textResponse());
    vi.stubGlobal('fetch', fetchMock);
    const res = await handler(event(UA, { input: 'hello' }));
    expect(res.statusCode).toBe(402);
    expect(JSON.parse(res.body)).toEqual({ error: 'Add your OpenAI API key in Settings to use this feature.', code: 'NO_API_KEY', provider: 'openai' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.supabase.rpc).not.toHaveBeenCalled();
  });

  it('demo requests need no key and consume nothing', async () => {
    process.env['AI_QUOTA_ENABLED'] = 'true';
    const store = makeKeyStore([]);
    const { withAuthQuota } = loadCjs('_quota.js', store.stubs);
    const inner = vi.fn(async () => ({ statusCode: 200, body: '{}' }));
    const res = await withAuthQuota(inner)(event(UA, { demo: true }));
    expect(res.statusCode).toBe(200);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(store.supabase.rpc).not.toHaveBeenCalled();
    expect((await withAuthQuota(inner)(event(UA, { contactId: 'x' }))).statusCode).toBe(402); // a real request without a key
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('with a saved key it works, uses that key, and quota is disabled by default (no RPC)', async () => {
    const store = makeKeyStore([keyRow(UA, 'openai', KEY_A)]);
    const handler = loadCjs('ai-respond.js', store.stubs).handler;
    const fetchMock = vi.fn(async (_u: string, _i: any) => textResponse('hi'));
    vi.stubGlobal('fetch', fetchMock);
    for (let i = 0; i < 3; i++) expect((await handler(event(UA, { input: `q${i}` }))).statusCode).toBe(200);
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe(`Bearer ${KEY_A}`);
    expect(store.supabase.rpc).not.toHaveBeenCalled();
    // user B has no key: A's key is never borrowed
    expect((await handler(event(UB, { input: 'q' }))).statusCode).toBe(402);
  });

  it('quota is enforced only when AI_QUOTA_ENABLED === "true"', async () => {
    const store = makeKeyStore([]);
    const { consumeQuota, quotaEnabled } = loadCjs('_quota.js', store.stubs);
    expect(quotaEnabled()).toBe(false);
    expect(await consumeQuota(UA, 2)).toMatchObject({ ok: true });
    expect(store.supabase.rpc).not.toHaveBeenCalled();
    process.env['AI_QUOTA_ENABLED'] = 'true';
    expect(await consumeQuota(UA, 2)).toMatchObject({ ok: true });
    expect(store.supabase.rpc).toHaveBeenCalledTimes(2);
  });

  it('every AI endpoint is covered: functions that call a provider are wrapped by withAuthQuota or withAuth', async () => {
    const { readdirSync, readFileSync } = await import('fs');
    const dir = new URL('../../netlify/functions/', import.meta.url).pathname;
    const offenders: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js') && !x.startsWith('_'))) {
      const src = readFileSync(dir + f, 'utf8');
      if (/process\.env\.OPENAI_API_KEY/.test(src)) offenders.push(`${f}: reads the platform key`);
      if (/api\.openai\.com/.test(src)) offenders.push(`${f}: calls OpenAI directly`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('background flows use the data owner\'s key', () => {
  const seed = (rows: any[] = []) => ({
    user_ai_settings: [
      { user_id: UA, settings: { agent_control: { inbox: 'sales@tenant-a.test' } } },
      { user_id: UB, settings: { agent_control: { inbox: 'sales@tenant-b.test' } } },
    ],
    contacts: [
      { id: 'contact-a', user_id: UA, email: 'p@x.test', firstname: 'Pat', company: 'A Corp' },
      { id: 'contact-b', user_id: UB, email: 'p@x.test', firstname: 'Bo', company: 'B Corp' },
    ],
    emails: [], agent_logs: [], autopilot_logs: [],
    autopilot_state: [
      { id: 'st-a', lead_id: 'contact-a', agent_type: 'sdr_autopilot', status: 'active', user_id: UA, state_json: {} },
      { id: 'st-b', lead_id: 'contact-b', agent_type: 'sdr_autopilot', status: 'active', user_id: UB, state_json: {} },
    ],
    contact_agent_settings: [{ contact_id: 'contact-a', followup_mode: '2-step' }, { contact_id: 'contact-b', followup_mode: '2-step' }],
    user_api_keys: rows,
  });
  const webhook = (to: string) => ({
    httpMethod: 'POST', headers: { 'x-webhook-secret': 's3' },
    body: JSON.stringify({ from: 'p@x.test', to, subject: 'hi', text: 'tell me more', messageId: `m-${to}` }),
  });

  beforeEach(() => { process.env['INBOUND_EMAIL_WEBHOOK_SECRET'] = 's3'; });
  afterEach(() => { delete process.env['INBOUND_EMAIL_WEBHOOK_SECRET']; });

  it('inbound-email-webhook auto-reply runs with the tenant\'s own OpenAI key', async () => {
    const db = makeMemDb(seed([keyRow(UA, 'openai', KEY_A), keyRow(UB, 'openai', KEY_B)]) as any);
    const fetchMock = stubFetch(() => textResponse(JSON.stringify({ subject: 'Re: hi', body: 'Thanks Pat' })));
    const handler = loadCjs('inbound-email-webhook.js', { ...supabaseStubs(db) }).handler;
    expect(parse(await handler(webhook('sales@tenant-a.test'))).processed).toBe(true);
    expect(parse(await handler(webhook('sales@tenant-b.test'))).processed).toBe(true);
    const keys = fetchMock.mock.calls.map((c) => authHeader(c[1]));
    expect(keys).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
    expect(keys.join()).not.toContain(PLATFORM);
    expect(db.tables['emails'].filter((e: any) => e.agent_type === 'auto_reply').map((e: any) => e.user_id).sort()).toEqual([UA, UB].sort());
  });

  it('a tenant without a key gets no AI reply (never the platform key), the inbound mail is still stored and the owner is told why', async () => {
    const db = makeMemDb(seed([keyRow(UB, 'openai', KEY_B)]) as any);
    const fetchMock = stubFetch(() => textResponse(JSON.stringify({ subject: 'Re: hi', body: 'Thanks' })));
    const handler = loadCjs('inbound-email-webhook.js', { ...supabaseStubs(db) }).handler;
    const res = parse(await handler(webhook('sales@tenant-a.test')));
    expect(res).toMatchObject({ processed: true, contactId: 'contact-a' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.tables['emails'].some((e: any) => e.is_inbound && e.user_id === UA)).toBe(true);
    expect(db.tables['emails'].some((e: any) => e.agent_type === 'auto_reply')).toBe(false);
    expect(db.tables['agent_logs'].some((l: any) => l.user_id === UA && /OpenAI API key/.test(l.message))).toBe(true);
  });
});

describe('agents-sdk-run: key per run, never process-wide', () => {
  it('builds a Runner + OpenAIProvider with the caller\'s key and does not call setDefaultOpenAIKey', async () => {
    const rows = [keyRow(UA, 'openai', KEY_A), keyRow(UB, 'openai', KEY_B)];
    const store = makeKeyStore(rows);
    store.stubs['@supabase/supabase-js' as keyof typeof store.stubs] = { createClient: () => store.supabase } as any;
    const mod = loadCjs('agents-sdk-run.js', store.stubs);
    const providers: any[] = [];
    class OpenAIProvider { opts: any; constructor(o: any) { this.opts = o; providers.push(this); } async close() { /* noop */ } }
    class Runner { cfg: any; constructor(c: any) { this.cfg = c; } async run(agent: any) { return { finalOutput: 'ok', lastAgent: agent, newItems: [], rawResponses: [] }; } }
    class Agent { constructor(c: any) { Object.assign(this, { handoffs: [], tools: [] }, c); } static create(c: any) { return new Agent(c); } }
    const setDefaultOpenAIKey = vi.fn();
    const sdk = { Agent, Runner, OpenAIProvider, tool: (t: any) => t, setDefaultOpenAIKey, setOpenAIAPI: vi.fn(), setTracingDisabled: vi.fn() };
    mod.__test.setSdk(sdk, z);
    const [a, b] = await Promise.all([
      mod.handler(event(UA, { input: 'hello' })),
      mod.handler(event(UB, { input: 'hello' })),
    ]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(providers.map((p) => p.opts.apiKey).sort()).toEqual([KEY_A, KEY_B].sort());
    expect(providers.every((p) => p.opts.useResponses === true)).toBe(true);
    expect(setDefaultOpenAIKey).not.toHaveBeenCalled();
  });
});

describe('voice: ElevenLabs vs OpenAI TTS (lib/voice/createVoiceMessage)', () => {
  const audio = (bytes = [1, 2, 3]) => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(bytes).buffer, json: async () => ({}) });
  const useStore = (rows: any[]) => { const store = makeKeyStore(rows); holder.supabase = store.supabase; return store; };

  beforeEach(async () => { (await import('../../lib/core/userKeys')).clearKeyCache(); });

  it('uses ElevenLabs when the user has an ElevenLabs key (voice from request, model default, mp3_44100_128), never OpenAI', async () => {
    useStore([keyRow(UA, 'elevenlabs', EL_A), keyRow(UA, 'openai', KEY_A)]);
    const { synthesizeSpeech } = await import('../../lib/voice/createVoiceMessage');
    const fetchImpl = vi.fn(async () => audio()) as any;
    const out = await synthesizeSpeech('hello there', { userId: UA, voiceId: 'voice_123', fetchImpl });
    expect(out).toMatchObject({ provider: 'elevenlabs', mimeType: 'audio/mpeg', base64: Buffer.from([1, 2, 3]).toString('base64') });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice_123?output_format=mp3_44100_128');
    expect(init.headers['xi-api-key']).toBe(EL_A);
    expect(JSON.parse(init.body)).toEqual({ text: 'hello there', model_id: 'eleven_multilingual_v2' });
  });

  it('voice id falls back to ELEVENLABS_DEFAULT_VOICE_ID, then to the first account voice; ELEVENLABS_MODEL is honoured', async () => {
    useStore([keyRow(UA, 'elevenlabs', EL_A)]);
    const { synthesizeSpeech } = await import('../../lib/voice/createVoiceMessage');
    process.env['ELEVENLABS_DEFAULT_VOICE_ID'] = 'env_voice_1';
    process.env['ELEVENLABS_MODEL'] = 'eleven_turbo_v2_5';
    let f = vi.fn(async () => audio()) as any;
    await synthesizeSpeech('hi', { userId: UA, fetchImpl: f });
    expect(f.mock.calls[0][0]).toContain('/v1/text-to-speech/env_voice_1');
    expect(JSON.parse(f.mock.calls[0][1].body).model_id).toBe('eleven_turbo_v2_5');
    delete process.env['ELEVENLABS_DEFAULT_VOICE_ID'];
    f = vi.fn(async (url: string) => (String(url).endsWith('/v1/voices') ? ({ ok: true, status: 200, json: async () => ({ voices: [{ voice_id: 'first_voice' }, { voice_id: 'second' }] }) }) : audio())) as any;
    await synthesizeSpeech('hi', { userId: UA, fetchImpl: f });
    expect(f.mock.calls[0][0]).toBe('https://api.elevenlabs.io/v1/voices');
    expect(f.mock.calls[1][0]).toContain('/v1/text-to-speech/first_voice');
  });

  it('falls back to OpenAI TTS with the user\'s OpenAI key when there is no ElevenLabs key', async () => {
    useStore([keyRow(UA, 'openai', KEY_A)]);
    const { synthesizeSpeech } = await import('../../lib/voice/createVoiceMessage');
    const fetchImpl = vi.fn(async () => audio()) as any;
    const out = await synthesizeSpeech('hello', { userId: UA, fetchImpl });
    expect(out.provider).toBe('openai');
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.openai.com/v1/audio/speech');
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${KEY_A}`);
  });

  it('with neither key it throws NO_API_KEY and calls nothing; ElevenLabs errors are mapped to the user\'s key problems', async () => {
    useStore([]);
    const { synthesizeSpeech } = await import('../../lib/voice/createVoiceMessage');
    const f = vi.fn(async () => audio()) as any;
    await expect(synthesizeSpeech('hello', { userId: UA, fetchImpl: f })).rejects.toMatchObject({ code: 'NO_API_KEY', statusCode: 402 });
    expect(f).not.toHaveBeenCalled();

    useStore([keyRow(UA, 'elevenlabs', EL_A)]);
    const { clearKeyCache } = await import('../../lib/core/userKeys'); clearKeyCache();
    const bad = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ detail: { status: 'invalid_api_key', message: 'bad' } }) })) as any;
    const err: any = await synthesizeSpeech('hello', { userId: UA, voiceId: 'voice_123', fetchImpl: bad }).catch((e) => e);
    const errors = loadCjs('_errors.js', makeKeyStore().stubs);
    expect(JSON.parse(errors.aiError('f', err).body)).toMatchObject({ code: 'INVALID_API_KEY', provider: 'elevenlabs' });
    const quota = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ detail: { status: 'quota_exceeded' } }) })) as any;
    const qerr: any = await synthesizeSpeech('hello', { userId: UA, voiceId: 'voice_123', fetchImpl: quota }).catch((e) => e);
    expect(JSON.parse(errors.aiError('f', qerr).body)).toMatchObject({ code: 'PROVIDER_QUOTA', provider: 'elevenlabs' });
  });

  it('rejects a voice id that could alter the request path', async () => {
    useStore([keyRow(UA, 'elevenlabs', EL_A)]);
    const { synthesizeSpeech } = await import('../../lib/voice/createVoiceMessage');
    const f = vi.fn(async () => audio()) as any;
    await expect(synthesizeSpeech('hi', { userId: UA, voiceId: '../v1/user', fetchImpl: f })).rejects.toThrow(/voice id/i);
    expect(f).not.toHaveBeenCalled();
  });

  it('the voice job worker synthesizes with the contact owner\'s keys (background flow)', async () => {
    useStore([keyRow(UA, 'elevenlabs', EL_A), keyRow(UB, 'openai', KEY_B)]);
    process.env['ELEVENLABS_DEFAULT_VOICE_ID'] = 'default_voice';
    const db = makeMemDb({
      voice_jobs: [
        { id: 'j1', contact_id: 'ca', script: 'hi a', status: 'pending', created_at: '2020-01-01' },
        { id: 'j2', contact_id: 'cb', script: 'hi b', status: 'pending', created_at: '2020-01-02' },
        { id: 'j3', contact_id: 'cc', script: 'hi c', status: 'pending', created_at: '2020-01-03' },
      ],
      contacts: [
        { id: 'ca', email: 'a@x.test', user_id: UA },
        { id: 'cb', email: 'b@x.test', user_id: UB },
        { id: 'cc', email: 'c@x.test', user_id: '33333333-3333-4333-8333-333333333333' }, // owner without any key
      ],
    } as any);
    const f = stubFetch((url) => (url.includes('elevenlabs') ? audio() : audio([9])));
    const { processPendingVoiceJobs } = await import('../../lib/voice/processVoiceJobs');
    await processPendingVoiceJobs(10, db as any);
    const urls = f.mock.calls.map((c) => [String(c[0]), c[1].headers['xi-api-key'] || c[1].headers.Authorization]);
    expect(urls[0][0]).toContain('api.elevenlabs.io/v1/text-to-speech');
    expect(urls[0][1]).toBe(EL_A);
    expect(urls[1]).toEqual(['https://api.openai.com/v1/audio/speech', `Bearer ${KEY_B}`]);
    expect(f).toHaveBeenCalledTimes(2); // the third job never reached a provider
    const jobs = db.tables['voice_jobs'];
    expect(jobs.find((j: any) => j.id === 'j3')).toMatchObject({ status: 'failed', error: expect.stringContaining('API key') });
    expect(JSON.stringify(jobs)).not.toContain(PLATFORM);
  });
});

describe('lib/core: callOpenAI / responsesClient / streaming resolve the user\'s key', () => {
  it('runToolLoop resolves via userId (or context.userId for autopilot) and refuses to run without a key', async () => {
    holder.supabase = makeKeyStore([keyRow(UA, 'openai', KEY_A)]).supabase;
    const { clearKeyCache } = await import('../../lib/core/userKeys'); clearKeyCache();
    const created: any[] = [];
    vi.doMock('openai', () => ({ default: class { opts: any; responses = { create: async () => ({ id: 'r', status: 'completed', model: 'm', output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }] }) }; constructor(o: any) { created.push(o); this.opts = o; } } }));
    vi.resetModules();
    holder.supabase = makeKeyStore([keyRow(UA, 'openai', KEY_A)]).supabase;
    const { callOpenAI } = await import('../../lib/core/callOpenAI');
    expect(await callOpenAI('hi', { userId: UA })).toBe('done');
    expect(await callOpenAI('hi', { context: { userId: UA, contactId: 'c' } })).toBe('done'); // autopilot: owner from the tool context
    expect(created.map((c) => c.apiKey)).toEqual([KEY_A, KEY_A]);
    await expect(callOpenAI('hi', { userId: UB })).rejects.toMatchObject({ code: 'NO_API_KEY' });
    await expect(callOpenAI('hi')).rejects.toMatchObject({ code: 'NO_API_KEY' });
    vi.doUnmock('openai');
  });
});
