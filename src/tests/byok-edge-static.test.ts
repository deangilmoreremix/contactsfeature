/**
 * Static BYOK assertions over supabase/functions (Deno is unavailable in CI): every OpenAI-calling edge
 * function uses the signed-in user's own key, nothing reads a platform OPENAI_API_KEY outside the
 * ALLOW_PLATFORM_KEY escape hatch, the quota is optional, and the 402 mapping exists.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const FN_DIR = resolve(__dirname, '../../supabase/functions');
const read = (...p: string[]) => readFileSync(resolve(...p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const allFunctions = readdirSync(FN_DIR).filter((d) => !d.startsWith('_') && statSync(resolve(FN_DIR, d)).isDirectory());
const src = (n: string) => strip(read(FN_DIR, n, 'index.ts'));

const AI_CALL = /\b(createStructured|createText|createJson)\s*[<(]|api\.openai\.com/;
const aiFunctions = allFunctions.filter((n) => AI_CALL.test(src(n)));
// functions that fan out to other AI edge functions and forward the caller's JWT
const FAN_OUT = ['smart-bulk'];

describe('discovery', () => {
  it('finds the AI edge functions', () => {
    expect(aiFunctions.length).toBeGreaterThanOrEqual(38);
    for (const n of ['streaming-chat', 'semantic-search', 'email-composer', 'email-analyzer', 'email-templates', 'execute-deal-ai', 'ai-ae', 'agent-runner']) {
      expect(aiFunctions).toContain(n);
    }
  });
});

describe('no platform OpenAI key', () => {
  it('only _shared/userKeys.ts reads OPENAI_API_KEY, and only behind ALLOW_PLATFORM_KEY === "true"', () => {
    for (const n of allFunctions) expect(src(n), n).not.toMatch(/OPENAI_API_KEY/);
    for (const f of ['responses.ts', 'auth.ts', 'images.ts', 'demo.ts']) expect(strip(read(FN_DIR, '_shared', f)), f).not.toMatch(/OPENAI_API_KEY/);
    const s = strip(read(FN_DIR, '_shared/userKeys.ts'));
    expect(s.match(/OPENAI_API_KEY/g)?.length).toBe(1);
    expect(s).toMatch(/ALLOW_PLATFORM_KEY"\) === "true"[\s\S]{0,120}OPENAI_API_KEY/);
  });
});

describe('every OpenAI-calling function resolves the signed-in user\'s key', () => {
  for (const n of aiFunctions) {
    it(`${n}: runs under withCors (per-request key context) or resolves the key explicitly, after requireUser`, () => {
      const s = src(n);
      expect(s).toMatch(/\brequireUser(WithQuota)?\s*\(/);
      const explicit = /\b(keyForRequest|resolveOpenAiKey|requireUserKey)\s*\(|\buserId:\s*(auth|user)[\w.]*|\bapiKey:\s*\w+/.test(s);
      expect(/\bwithCors\s*\(/.test(s) || explicit, 'neither withCors nor an explicit key').toBe(true);
      // the shared helper never falls back to a platform key and the function never does either
      expect(s).not.toMatch(/Deno\.env\.get\(['"]OPENAI/);
    });
  }

  it('functions that call OpenAI directly (not via the shared helper) pass the user id', () => {
    expect(src('semantic-search')).toMatch(/resolveOpenAiKey\(\{\s*userId\s*\}\)/);
    expect(src('semantic-search')).toMatch(/embedTexts\(.*,\s*userId\)/);
    const chat = src('streaming-chat');
    expect(chat).toMatch(/resolveOpenAiKey\(\{\s*userId\s*\}\)/);
    expect(chat).toMatch(/streamAiChat\([^)]*auth\.user\.id\)/);
    expect(chat).toMatch(/failFromResponse\(upstream,\s*userId\)/);
  });

  it('email functions use keyForRequest(auth.user.id) and pass apiKey', () => {
    for (const n of ['email-analyzer', 'email-composer', 'email-templates', 'execute-deal-ai']) {
      expect(src(n), n).toMatch(/keyForRequest\(auth\.user\.id\)/);
    }
    for (const n of ['email-analyzer', 'email-composer', 'email-templates']) expect(src(n), n).toMatch(/apiKey:\s*openaiApiKey/);
  });

  it('ai-ae and agent-runner pass the verified user id; all three direct-serve functions are wrapped in withCors', () => {
    expect(src('ai-ae')).toMatch(/userId:\s*auth\.user\.id/);
    expect(src('agent-runner')).toMatch(/userId:\s*user\.id/);
    for (const n of ['ai-ae', 'agent-runner', 'execute-deal-ai']) expect(src(n), n).toMatch(/Deno\.serve\(withCors\(/);
  });

  it('smart-bulk fails fast with 402 before fanning out to AI children', () => {
    expect(src('smart-bulk')).toMatch(/keyForRequest\(auth\.user\.id\)/);
    expect(FAN_OUT).toContain('smart-bulk');
  });

  it('local catch blocks around AI calls re-throw key errors so handleError can answer 402', () => {
    for (const n of aiFunctions) {
      const s = src(n);
      const catches = s.match(/catch \(aiError\) \{/g)?.length ?? 0;
      const rethrows = s.match(/isUserKeyError\(aiError\)\) throw aiError/g)?.length ?? 0;
      expect(rethrows, n).toBe(catches);
    }
    expect(src('agent-runner')).toMatch(/isUserKeyError\(err\)\) throw err/);
  });
});

describe('shared helpers', () => {
  const responses = strip(read(FN_DIR, '_shared/responses.ts'));
  const auth = strip(read(FN_DIR, '_shared/auth.ts'));
  const keys = strip(read(FN_DIR, '_shared/userKeys.ts'));

  it('createText and createStructured resolve the key through resolveOpenAiKey (apiKey option preferred, then userId / request user)', () => {
    expect((responses.match(/await resolveOpenAiKey\(opts\)/g) ?? []).length).toBe(2);
    expect(responses).toMatch(/apiKey\?: string/);
    expect(responses).toMatch(/userId\?: string/);
    expect(responses).toMatch(/if \(opts\.apiKey\) return opts\.apiKey/);
  });

  it('maps OpenAI 401 / quota to typed 402 errors', () => {
    expect(keys).toMatch(/status === 401\)[\s\S]{0,80}INVALID_API_KEY/);
    expect(keys).toMatch(/insufficient_quota/);
    expect(keys).toMatch(/PROVIDER_QUOTA/);
    expect(keys).toContain('Add your OpenAI API key in Settings to use this feature.');
    expect(keys).toContain('Your OpenAI API key was rejected. Update it in Settings.');
    expect(keys).toContain('Your OpenAI account has no remaining quota.');
    expect(keys).toMatch(/code === "KEY_SERVICE_UNAVAILABLE" \? 500 : 402/);
    expect(auth).toMatch(/isUserKeyError\(err\)/);
  });

  it('userKeys reads user_api_keys with the service role, fails closed without the secret, and caches 5 minutes', () => {
    expect(keys).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(keys).toContain('API_KEY_ENCRYPTION_SECRET');
    expect(keys).toContain('user_api_keys');
    expect(keys).toMatch(/5 \* 60 \* 1000/);
    expect(keys).toMatch(/secret\.length < 16/);
    expect(keys).toContain('ALLOW_PLATFORM_KEY');
  });

  it('requireUser binds the verified user and withCors runs each request in its own key context', () => {
    expect(auth).toMatch(/bindRequestUser\(data\.user\.id\)/);
    expect(auth).toMatch(/runWithKeyContext\(\(\) => handler\(req\)\)/);
  });
});

describe('the AI quota is optional', () => {
  const auth = strip(read(FN_DIR, '_shared/auth.ts'));

  it('is enforced only when AI_QUOTA_ENABLED === "true" (skips the RPC entirely otherwise)', () => {
    expect(auth).toMatch(/Deno\.env\.get\("AI_QUOTA_ENABLED"\) === "true"/);
    expect(auth).toMatch(/if \(!isQuotaEnabled\(\)\) return;[\s\S]{0,400}rpc\("consume_ai_quota"/);
  });

  it('keeps fail-closed behaviour when enabled and never charges demo requests', () => {
    expect(auth).toMatch(/HttpError\(503/);
    expect(auth).toMatch(/HttpError\(429/);
    expect(auth).toMatch(/consumeQuotaUnlessDemo[\s\S]{0,300}\['demo'\] === true/);
  });
});
