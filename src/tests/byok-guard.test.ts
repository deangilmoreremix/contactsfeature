// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'tests' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|cjs|mjs)$/.test(name)) out.push(full);
  }
  return out;
};

describe('BYOK guard: no platform OpenAI key', () => {
  it('no server or app code reads OPENAI_API_KEY / SMARTCRM-wide keys from the environment', () => {
    const offenders: string[] = [];
    for (const dir of ['netlify/functions', 'supabase/functions', 'lib', 'src']) {
      for (const file of walk(path.join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        if (/process\.env\.OPENAI_API_KEY|process\.env\[['"]OPENAI_API_KEY|Deno\.env\.get\(\s*['"]OPENAI_API_KEY/.test(text)) {
          offenders.push(path.relative(ROOT, file));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every function that calls api.openai.com does so with a per-request key', () => {
    const offenders: string[] = [];
    const allowedFiles = new Set(['ai-key.js']); // verifies a key the user is submitting
    for (const dir of ['netlify/functions', 'supabase/functions']) {
      for (const file of walk(path.join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        if (!text.includes('api.openai.com')) continue;
        if (allowedFiles.has(path.basename(file))) continue;
        const usesUserKey = /currentAi\(|requireUserAi|getUserAi|userAi\b|aiContext|apiKey\b/.test(text);
        if (!usesUserKey) offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('server files never build a module-level OpenAI client', () => {
    const offenders: string[] = [];
    for (const file of walk(path.join(ROOT, 'netlify/functions'))) {
      const text = readFileSync(file, 'utf8');
      if (/^const \w+ = new OpenAI\(/m.test(text)) offenders.push(path.relative(ROOT, file));
    }
    expect(offenders).toEqual([]);
  });
});

describe('OpenAI-only guard', () => {
  it('no code calls Gemini or reads a Gemini key', () => {
    const offenders: string[] = [];
    for (const dir of ['netlify/functions', 'supabase/functions', 'lib', 'src']) {
      for (const file of walk(path.join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        if (/generativelanguage\.googleapis\.com|GEMINI_API_KEY|@google\/generative-ai/.test(text)) {
          offenders.push(path.relative(ROOT, file));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('request bodies sent to api.openai.com carry no GPT-5-incompatible params', () => {
    const offenders: string[] = [];
    for (const dir of ['netlify/functions', 'supabase/functions']) {
      for (const file of walk(path.join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        if (!text.includes('api.openai.com')) continue;
        const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        if (/\btemperature\s*:|\bmax_tokens\s*:|\btop_p\s*:/.test(code)) offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no server code hard-codes a pre-GPT-5 chat model', () => {
    const offenders: string[] = [];
    for (const dir of ['netlify/functions', 'supabase/functions']) {
      for (const file of walk(path.join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        if (/['"]gpt-(4o|4o-mini|4-turbo|4\.1|3\.5-turbo)['"]/.test(text)) offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('BYOK email guard: no platform email key', () => {
  it('no code reads a platform-wide email provider key or sender from the environment', () => {
    const offenders: string[] = [];
    const pattern = /(process\.env\.|process\.env\[['"]|Deno\.env\.get\(\s*['"])(RESEND_API_KEY|SENDGRID_API_KEY|SDR_FROM_EMAIL|SDR_FROM_NAME|FROM_EMAIL)/;
    for (const dir of ['netlify/functions', 'supabase/functions', 'lib', 'src']) {
      for (const file of walk(path.join(ROOT, dir))) {
        if (pattern.test(readFileSync(file, 'utf8'))) offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('only the server email provider module talks to Resend or SendGrid (never the browser)', () => {
    const offenders: string[] = [];
    for (const dir of ['netlify/functions', 'supabase/functions', 'lib', 'src']) {
      for (const file of walk(path.join(ROOT, dir))) {
        if (path.basename(file) === '_emailProvider.js') continue;
        if (/api\.resend\.com|api\.sendgrid\.com/.test(readFileSync(file, 'utf8'))) offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('server code never returns or logs the decrypted email key', () => {
    const text = readFileSync(path.join(ROOT, 'netlify/functions/email-key.js'), 'utf8');
    expect(text).not.toMatch(/console\.(log|info|warn|error)\([^)]*apiKey/);
    expect(text).not.toMatch(/ok\(\{[^}]*apiKey/);
  });
});

describe('authedFetch BYOK handling', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  const load = async (response: Response) => {
    vi.doMock('../lib/supabase', () => ({
      supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } },
    }));
    vi.stubGlobal('fetch', vi.fn(async () => response));
    const { authedFetch } = await import('../utils/authedFetch');
    const { AI_KEY_REQUIRED_EVENT, AiKeyRequiredError } = await import('../utils/aiKeyRequired');
    return { authedFetch, AI_KEY_REQUIRED_EVENT, AiKeyRequiredError };
  };

  it('throws AiKeyRequiredError and notifies the UI on 428 ai_key_required', async () => {
    const dispatch = vi.fn();
    vi.stubGlobal('window', { dispatchEvent: dispatch });
    const res = new Response(JSON.stringify({ error: 'Add your OpenAI API key in Settings', code: 'ai_key_required' }), { status: 428 });
    const { authedFetch, AiKeyRequiredError } = await load(res);
    await expect(authedFetch('/.netlify/functions/x', { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(AiKeyRequiredError);
    expect(dispatch).toHaveBeenCalled();
  });

  it('passes other responses through untouched', async () => {
    const res = new Response(JSON.stringify({ ok: true }), { status: 200 });
    const { authedFetch } = await load(res);
    const out = await authedFetch('/.netlify/functions/x');
    expect(out.status).toBe(200);
  });
});
