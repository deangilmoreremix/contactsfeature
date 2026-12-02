// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { decideMood, determineMood } from '../../lib/mood/determineMood';
import { computeRiskFactors } from '../../lib/heatmap/computeDealRisk';
import { isDemoRecord, isUuid, publicContact } from '../../lib/memory/contactAccess';
import { fillPlaceholders } from '../../lib/voice/voiceAgent';
import { synthesizeSpeech, MAX_TTS_CHARS } from '../../lib/voice/createVoiceMessage';
import { renderVideo, VideoProviderNotConfiguredError } from '../../lib/video/renderVideo';

afterEach(() => { vi.unstubAllGlobals(); delete process.env['VIDEO_RENDER_URL']; });

describe('mood rules', () => {
  it('prioritises risk/objections, then status, then stage', () => {
    expect(determineMood({}, { risk_score: 80 })).toBe('urgent');
    expect(determineMood({}, { objection_level: 7 })).toBe('urgent');
    expect(determineMood({ status: 'churn_risk' }, { stage: 'proposal' })).toBe('calm');
    expect(determineMood({}, { stage: 'Negotiation' })).toBe('precision');
    expect(determineMood({}, { stage: 'discovery' })).toBe('insight');
    expect(determineMood(null, null)).toBe('friendly');
    expect(decideMood({}, { risk_score: '75' as any }).reason).toContain('75');
  });
});

describe('deal risk factors', () => {
  it('derives bounded, deterministic factors from tracked deal fields only', () => {
    expect(computeRiskFactors({ days_since_reply: 15, stage_stagnation: 30, objection_level: 10, stage: 'proposal' }))
      .toEqual({ replyFrequency: 0.5, stageDuration: 1, objections: 1, baselineScore: 80, stage: 'proposal' });
    expect(computeRiskFactors({ days_since_reply: 999, stage_stagnation: -5, objection_level: 'x' as any }).baselineScore).toBe(40);
    expect(computeRiskFactors({}).baselineScore).toBe(0);
  });
});

describe('contact access helpers', () => {
  it('recognises demo records in both column spellings and strips PII', () => {
    expect(isDemoRecord({ isMockData: true })).toBe(true);
    expect(isDemoRecord({ datasource: 'mock' })).toBe(true);
    expect(isDemoRecord({ createdBy: 'demo' })).toBe(true);
    expect(isDemoRecord({ dataSource: 'manual', createdBy: 'user' })).toBe(false);
    expect(isDemoRecord(null)).toBe(false);
    expect(publicContact({ id: '1', name: 'A', email: 'a@b.co', phone: '5551112222' })).not.toHaveProperty('email');
    expect(isUuid('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(true);
    expect(isUuid("1' or '1'='1")).toBe(false);
  });
});

describe('voice helpers', () => {
  it('fills name placeholders', () => {
    expect(fillPlaceholders('Hi {{name}} / {{first_name}} at {{company}}', { name: 'Ada Lovelace', company: 'Acme' }))
      .toBe('Hi Ada Lovelace / Ada at Acme');
    expect(fillPlaceholders('Hi {{name}}', {})).toBe('Hi there');
  });

  it('refuses empty, oversized or key-less synthesis and never returns fake audio', async () => {
    await expect(synthesizeSpeech('  ', { apiKey: 'k' })).rejects.toThrow(/empty/);
    await expect(synthesizeSpeech('x'.repeat(MAX_TTS_CHARS + 1), { apiKey: 'k' })).rejects.toThrow(/too long/);
    const saved = { k: process.env['OPENAI_API_KEY'], a: process.env['ALLOW_PLATFORM_KEY'] };
    delete process.env['OPENAI_API_KEY']; delete process.env['ALLOW_PLATFORM_KEY'];
    await expect(synthesizeSpeech('hello')).rejects.toMatchObject({ code: 'NO_API_KEY', statusCode: 402 });
    if (saved.k) process.env['OPENAI_API_KEY'] = saved.k;
    if (saved.a) process.env['ALLOW_PLATFORM_KEY'] = saved.a;
  });

  it('calls the speech endpoint with the Responses-era audio contract', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array([9, 9]).buffer })) as any;
    const out = await synthesizeSpeech('hello', { apiKey: 'k', fetchImpl });
    expect(out).toEqual({ base64: Buffer.from([9, 9]).toString('base64'), mimeType: 'audio/mpeg', provider: 'openai' });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.openai.com/v1/audio/speech');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({ input: 'hello', response_format: 'mp3' });
  });
});

describe('video rendering', () => {
  it('throws instead of fabricating a video when no provider is configured', async () => {
    await expect(renderVideo('demo', 'script', {})).rejects.toBeInstanceOf(VideoProviderNotConfiguredError);
  });

  it('returns the provider video_url and rejects answers without one', async () => {
    process.env['VIDEO_RENDER_URL'] = 'https://render.example.com/r';
    const ok = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ video_url: 'https://cdn.example.com/v.mp4' }) })) as any;
    expect(await renderVideo('demo', 's', { storyboard: [] }, ok)).toEqual({ videoUrl: 'https://cdn.example.com/v.mp4' });
    const bad = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })) as any;
    await expect(renderVideo('demo', 's', {}, bad)).rejects.toThrow(/video_url/);
  });
});
