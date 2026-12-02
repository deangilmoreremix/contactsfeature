// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const SRC = readFileSync(resolve(__dirname, '../../netlify/functions/process-media-jobs.js'), 'utf8');

function load() {
  const video = vi.fn(async () => [{ id: 'v1' }, { id: 'v2' }]);
  const voice = vi.fn(async () => [{ id: 'a1' }]);
  let cron = '';
  const stubs: Record<string, unknown> = {
    '@netlify/functions': { schedule: (expr: string, fn: unknown) => { cron = expr; return fn; } },
    './_supabaseClient': { supabase: { tag: 'service-client' } },
    './_logger': { createLogger: () => ({ info() {}, error() {}, warn() {}, debug() {}, setCorrelationId() {} }) },
    '../../lib/video/processVideoJobs': { processPendingVideoJobs: video },
    '../../lib/voice/processVoiceJobs': { processPendingVoiceJobs: voice },
  };
  const module = { exports: {} as any };
  new Function('require', 'module', 'exports', SRC)((id: string) => {
    if (!(id in stubs)) throw new Error(`unexpected require ${id}`);
    return stubs[id];
  }, module, module.exports);
  return { exports: module.exports, video, voice, cron: () => cron };
}

const ENV_KEYS = ['VIDEO_RENDER_URL', 'VOICE_AUTO_SEND', 'MCP_BASE_URL', 'MCP_AUTH_TOKEN'];
describe('process-media-jobs scheduled worker', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => { ENV_KEYS.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; }); });
  afterEach(() => { ENV_KEYS.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }); });

  it('is scheduled and does nothing when no provider is configured', async () => {
    const w = load();
    expect(w.cron()).toBe('*/10 * * * *');
    const res = await w.exports.handler();
    expect(res.statusCode).toBe(200);
    expect(w.video).not.toHaveBeenCalled();
    expect(w.voice).not.toHaveBeenCalled();
  });

  it('renders video only when VIDEO_RENDER_URL is set, with the service client', async () => {
    process.env['VIDEO_RENDER_URL'] = 'https://render.example';
    const w = load();
    const summary = await w.exports.run();
    expect(w.video).toHaveBeenCalledWith(5, { tag: 'service-client' });
    expect(summary.video).toBe('processed 2');
    expect(w.voice).not.toHaveBeenCalled();
  });

  it('never delivers voice unless auto-send AND provider AND auth token are all set', async () => {
    process.env['MCP_BASE_URL'] = 'https://mcp.example';
    process.env['VOICE_AUTO_SEND'] = 'true';
    let w = load(); await w.exports.run();
    expect(w.voice).not.toHaveBeenCalled();           // missing MCP_AUTH_TOKEN
    process.env['MCP_AUTH_TOKEN'] = 't';
    delete process.env['VOICE_AUTO_SEND'];
    w = load(); await w.exports.run();
    expect(w.voice).not.toHaveBeenCalled();           // auto-send not enabled
    process.env['VOICE_AUTO_SEND'] = 'true';
    w = load(); const summary = await w.exports.run();
    expect(w.voice).toHaveBeenCalledWith(10, { tag: 'service-client' });
    expect(summary.voice).toBe('processed 1');
  });

  it('reports failures without throwing', async () => {
    process.env['VIDEO_RENDER_URL'] = 'https://render.example';
    const w = load();
    w.video.mockRejectedValueOnce(new Error('provider down'));
    const summary = await w.exports.run();
    expect(summary.video).toBe('failed');
  });
});
