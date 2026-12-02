/**
 * Static security assertions over supabase/functions and the unapplied migrations.
 * Deno is not available in CI, so sources are read as text and checked for the properties the
 * security review required (auth before body/OpenAI, quota, no raw error leaks, tenant-safe RLS).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const FN_DIR = resolve(__dirname, '../../supabase/functions');
const MIG_DIR = resolve(__dirname, '../../supabase/migrations');

const read = (...p: string[]) => readFileSync(resolve(...p), 'utf8');
const fnSource = (name: string) => read(FN_DIR, name, 'index.ts');
const allFunctions = readdirSync(FN_DIR).filter((d) => !d.startsWith('_') && statSync(resolve(FN_DIR, d)).isDirectory());

/** Remove comments so assertions are not satisfied (or broken) by prose. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Functions that reach OpenAI directly or through _shared/responses.ts (explicit list guards detection regressions). */
const AI_FUNCTIONS = [
  'smart-score', 'personalized-messages', 'email-analyzer', 'email-composer', 'email-templates', 'duplicate-detection',
  'timeline-generator', 'relationship-insights', 'ai-enrichment', 'predictive-analytics', 'meeting-optimizer',
  'smart-enrichment', 'conversation-analysis', 'contact-detail-ai', 'contact-card-ai', 'smart-qualify', 'smart-categorize',
  'instant-response', 'ai-reasoning', 'document-summarizer', 'ai-insights', 'execute-deal-ai', 'ai-ae', 'deal-analysis',
  'smart-bulk', 'agent-runner', 'streaming-chat', 'semantic-search',
  'adaptive-playbook', 'communication-optimization', 'cross-sell-analysis', 'deal-health-analysis', 'discovery-questions',
  'feature-analysis', 'lead-nurturing', 'proposal-generation', 'roadmap-prioritization', 'sales-forecasting',
  'sales-training', 'value-propositions',
];

const AUTH_CALL = /\b(requireUserWithQuota|requireUser)\s*\(/;
const BODY_READ = /\breq\.json\s*\(|\breadJsonLimited\s*\(/;
const OPENAI_OR_DB = /\b(createStructured|createText|createJson|embedTexts|streamAiChat|generateAiChatResponse)\s*\(|api\.openai\.com/;

describe('edge function discovery', () => {
  it('every function that imports the OpenAI helper or calls api.openai.com is in the audited AI list', () => {
    const detected = allFunctions.filter((n) => {
      const s = stripComments(fnSource(n));
      return /_shared\/responses\.ts/.test(s) || /api\.openai\.com/.test(s);
    });
    const missing = detected.filter((n) => !AI_FUNCTIONS.includes(n));
    expect(missing).toEqual([]);
  });

  it('gemini-image-generator placeholder edge function is removed', () => {
    expect(existsSync(resolve(FN_DIR, 'gemini-image-generator'))).toBe(false);
  });
});

describe('H2: authentication and quota precede the body and OpenAI', () => {
  for (const name of AI_FUNCTIONS) {
    it(`${name}: requireUser runs before the body is read and before any OpenAI call`, () => {
      const s = stripComments(fnSource(name));
      expect(s).toMatch(/from ['"]\.\.\/_shared\/auth\.ts['"]/);
      const authIdx = s.search(AUTH_CALL);
      expect(authIdx, 'no requireUser/requireUserWithQuota call').toBeGreaterThan(-1);

      if (name === 'streaming-chat') {
        // Intentional exception: the unauthenticated demo path (no OpenAI, no DB) needs the body to be
        // detected, so the size-limited body is read first. Auth + quota must still precede all real work.
        const demoIdx = s.search(/demo === true/);
        expect(demoIdx).toBeGreaterThan(-1);
        expect(authIdx).toBeGreaterThan(demoIdx);
        expect(authIdx).toBeLessThan(s.search(/loadChatContext\(supabaseClient|streamAiChat\(message/));
      } else {
        const bodyIdx = s.search(BODY_READ);
        if (bodyIdx > -1) expect(authIdx).toBeLessThan(bodyIdx);
      }

      const aiIdx = s.search(OPENAI_OR_DB);
      if (aiIdx > -1) {
        // the call sites live in helper functions below the handler; the handler's auth call must come first
        expect(authIdx).toBeLessThan(aiIdx);
      }
    });

    it(`${name}: consumes the daily AI quota`, () => {
      const s = stripComments(fnSource(name));
      expect(s).toMatch(/\b(requireUserWithQuota|consumeQuotaUnlessDemo|consumeQuota)\s*\(/);
    });

    it(`${name}: does not create its own anon/service client from the raw Authorization header`, () => {
      const s = stripComments(fnSource(name));
      expect(s).not.toMatch(/headers:\s*\{\s*Authorization:\s*req\.headers\.get\(/);
    });
  }

  it('demo requests never consume quota (only an explicit demo === true is exempt)', () => {
    const s = stripComments(read(FN_DIR, '_shared/auth.ts'));
    expect(s).toMatch(/consumeQuotaUnlessDemo[\s\S]{0,300}(\.demo|\['demo'\]) === true/);
  });

  it('the quota is enforced through the SECURITY DEFINER RPC, failing closed', () => {
    const s = stripComments(read(FN_DIR, '_shared/auth.ts'));
    expect(s).toContain("rpc(\"consume_ai_quota\"");
    expect(s).toMatch(/HttpError\(429/);
    expect(s).toMatch(/HttpError\(503/);
    expect(s).toContain('AI_DAILY_QUOTA');
  });
});

describe('input caps (H2)', () => {
  it('document-summarizer caps base64 at ~6 MB decoded and text at 60k', () => {
    const s = fnSource('document-summarizer');
    expect(s).toMatch(/MAX_FILE_BASE64_CHARS\s*=\s*8_000_000/);
    expect(s).toMatch(/MAX_TEXT_CHARS\s*=\s*60000/);
  });
  for (const n of ['smart-bulk', 'smart-categorize', 'smart-qualify']) {
    it(`${n} caps batches at 25 items`, () => {
      expect(fnSource(n)).toMatch(/MAX_ITEMS\s*=\s*25/);
    });
  }
  it('smart-bulk limits concurrency to 3 and forwards the caller Authorization to child calls', () => {
    const s = fnSource('smart-bulk');
    expect(s).toMatch(/MAX_CONCURRENCY\s*=\s*3/);
    expect((s.match(/mapLimit\(contacts,\s*MAX_CONCURRENCY,/g) ?? []).length).toBeGreaterThanOrEqual(3); // all AI fan-outs
    expect((s.match(/headers:\s*\{\s*Authorization:\s*auth\.authHeader\s*\}/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
  it('semantic-search caps rows (~200) and options.limit (<= 50)', () => {
    const s = fnSource('semantic-search');
    expect(s).toMatch(/MAX_TOTAL_ROWS\s*=\s*200/);
    expect(s).toMatch(/MAX_RESULT_LIMIT\s*=\s*50/);
  });
  it('duplicate-detection caps contacts at 200 and reviewed groups at 60', () => {
    const s = fnSource('duplicate-detection');
    expect(s).toMatch(/MAX_CONTACTS\s*=\s*200/);
    expect(s).toMatch(/MAX_AI_GROUPS\s*=\s*60/);
  });
  it('email-composer caps webResearch, contact and context', () => {
    const s = fnSource('email-composer');
    expect(s).toMatch(/capString\(rawWebResearch,\s*4000\)/);
    expect(s).toMatch(/capString\(rawContact\.name,/);
  });
  it('ai-ae caps custom_prompt and serialized records', () => {
    const s = fnSource('ai-ae');
    expect(s).toMatch(/capString\(custom_prompt,\s*2000\)/);
    expect(s).toMatch(/capJson\(dealContext/);
  });
  it('shared responses helper accepts maxReasoningHeadroom (default 8000) and does not leak raw OpenAI bodies', () => {
    const s = stripComments(read(FN_DIR, '_shared/responses.ts'));
    expect(s).toMatch(/maxReasoningHeadroom\s*\?\?\s*8000/);
    expect(s).not.toMatch(/throw new Error\(`OpenAI API error/);
    expect(s).toContain('UNTRUSTED_DATA_NOTICE');
  });
});

describe('C1: admin-user-management', () => {
  const s = stripComments(fnSource('admin-user-management'));
  it('requires app_metadata.role === admin (never user_metadata) and answers 403 otherwise', () => {
    expect(s).toMatch(/app_metadata\?\.role\s*!==\s*'admin'/);
    expect(s).toMatch(/jsonError\(403/);
    expect(s).not.toMatch(/user_metadata\??\.role/);
  });
  it('checks the role before touching the service-role client', () => {
    expect(s.search(/app_metadata\?\.role/)).toBeLessThan(s.search(/createClient\(/));
  });
  it('caps list limit (<=100) and userIds (<=50) and does not return metadata or phone', () => {
    expect(s).toMatch(/MAX_LIST_LIMIT\s*=\s*100/);
    expect(s).toMatch(/MAX_DELETE_IDS\s*=\s*50/);
    const mapping = s.slice(s.indexOf('usersWithDetails'));
    expect(mapping.slice(0, 600)).not.toMatch(/phone|app_metadata|user_metadata/);
  });
});

describe('C2: send-email', () => {
  const s = stripComments(fnSource('send-email'));
  it('requires a user and ownership of the contact', () => {
    expect(s).toMatch(/requireUser\(req\)/);
    expect(s).toMatch(/\.eq\("user_id",\s*user\.id\)/);
  });
  it('ignores from_email / from_name / source / status from the body', () => {
    expect(s).not.toMatch(/payload\??\.(from_email|from_name|source|status)/);
    expect(s).toContain('SDR_FROM_EMAIL');
    expect(s).toMatch(/senderConfigured\s*\?\s*"queued"\s*:\s*"draft"/);
  });
  it('requires the recipient to equal the contact email, validates it and strips CR/LF from the subject', () => {
    expect(s).toMatch(/isValidEmail\(to\)/);
    expect(s).toMatch(/Recipient must match/);
    expect(s).toMatch(/stripCrLf\(/);
  });
});

describe('H1: sdr-autopilot', () => {
  const s = stripComments(fnSource('sdr-autopilot'));
  it('verifies contact ownership for single and bulk actions and never upserts with onConflict', () => {
    expect(s).toMatch(/ownedContacts\(/);
    expect(s).not.toMatch(/onConflict/);
    expect(s).not.toMatch(/\.upsert\(/);
  });
  it('scopes every autopilot_state update/select by user_id', () => {
    const updates = s.match(/\.from\("autopilot_state"\)[\s\S]*?;/g) ?? [];
    expect(updates.length).toBeGreaterThan(3);
    for (const u of updates) {
      if (/\.insert\(/.test(u)) continue;
      expect(u).toMatch(/\.eq\("user_id",\s*user\.id\)/);
    }
  });
  it('joins only the caller\'s contacts in status', () => {
    expect(s).toMatch(/contacts!autopilot_state_lead_id_fkey!inner/);
    expect(s).toMatch(/\.eq\("contacts\.user_id",\s*user\.id\)/);
  });
});

describe('H3: ai-ae and execute-deal-ai', () => {
  for (const n of ['ai-ae', 'execute-deal-ai']) {
    it(`${n} requires a user and loads deals through the user-scoped client`, () => {
      const s = stripComments(fnSource(n));
      expect(s).toMatch(/requireUser\(req\)/);
      expect(s).toMatch(/userClient/);
      expect(s).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    });
  }
});

describe('M4/M5/L-series', () => {
  it('agent-runner no longer filters deals by user_id and never returns Postgres error text', () => {
    const s = stripComments(fnSource('agent-runner'));
    expect(s).not.toMatch(/from\("deals"\)[^;]*\.eq\("user_id"/);
    expect(s).not.toMatch(/error:\s*`[^`]*\$\{[^}]*\.message\}/);
    expect(s).toContain('UNTRUSTED_DATA_NOTICE');
  });
  it('duplicate-detection prompt carries the untrusted-data notice', () => {
    expect(fnSource('duplicate-detection')).toContain('UNTRUSTED_DATA_NOTICE');
  });
  it('journey-manager passes the user-scoped client into helpers and uses real column names', () => {
    const s = stripComments(fnSource('journey-manager'));
    expect(s).toMatch(/requireUser\(req\)/);
    expect(s).not.toMatch(/\bsupabaseClient\b/);
    expect(s).toContain('event_timestamp');
    expect(s).not.toMatch(/\.order\('event_date'|event_date:\s*eventData/);
  });
  it('contacts requires a user', () => {
    expect(stripComments(fnSource('contacts'))).toMatch(/requireUser\(req\)/);
  });
  it('ai_usage_logs inserts use the user-scoped client and real column names', () => {
    for (const n of allFunctions) {
      const s = stripComments(fnSource(n));
      if (!s.includes('ai_usage_logs')) continue;
      expect(s, n).toContain('auth.userClient');
      expect(s, n).not.toMatch(/feature_used|model_id/);
    }
  });
  it('image generation calls the Netlify function only when NETLIFY_FUNCTIONS_BASE_URL is set', () => {
    const s = stripComments(read(FN_DIR, '_shared/images.ts'));
    expect(s).toContain('NETLIFY_FUNCTIONS_BASE_URL');
    for (const n of ['ai-ae', 'email-composer']) {
      expect(fnSource(n)).not.toContain('/functions/v1/gemini-image-generator');
    }
  });
});

describe('M7: no raw error text returned to clients', () => {
  const LEAK_PATTERNS: Array<[string, RegExp]> = [
    ['error: <x>.message', /\berror:\s*[\w.?]*(?:error|err|e|aiError|loadError)\??\.message\b/],
    ['content: <x>.message', /\bcontent:\s*(?:error|err|e)\.message\b/],
    ['details: ...', /\bdetails:\s/],
    ['message: <x>.message', /\bmessage:\s*(?:error|err)\s+instanceof\s+Error/],
    ['log_error: <x>.message', /log_error:/],
    ['template literal error text', /error:\s*`[^`]*\$\{[^}]*\.message[^}]*\}/],
  ];
  for (const name of allFunctions) {
    it(`${name} does not return error.message / details`, () => {
      const s = stripComments(fnSource(name));
      for (const [label, re] of LEAK_PATTERNS) {
        expect(re.test(s), `${name}: ${label}`).toBe(false);
      }
    });
  }
});

describe('migrations', () => {
  const files = [
    '20260401000000_media_memory_heatmap.sql',
    '20260402000000_calendar_skills_playbooks.sql',
    '20260403000000_ai_settings_and_agents.sql',
    '20260404000000_ai_quota_and_security_fixes.sql',
  ];
  const sql = Object.fromEntries(files.map((f) => [f, stripSql(read(MIG_DIR, f))]));
  function stripSql(s: string) {
    return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
  }

  it('contain no permissive USING (true) / WITH CHECK (true) policies', () => {
    for (const f of files) {
      expect(/\b(using|with\s+check)\s*\(\s*true\s*\)/i.test(sql[f]), f).toBe(false);
    }
  });

  it('never use FOR ALL for new policies', () => {
    for (const f of files) {
      expect(/create\s+policy[^;]*\bfor\s+all\b/i.test(sql[f]), f).toBe(false);
    }
  });

  it('every table that gets policies gets all four commands (outbound_agents is deliberately service-role only)', () => {
    const byTable = new Map<string, Set<string>>();
    for (const f of files) {
      const re = /create\s+policy\s+"[^"]+"\s+on\s+([\w.]+)\s+for\s+(select|insert|update|delete)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(sql[f]))) {
        const t = `${f.slice(0, 14)}:${m[1].replace(/^public\./, '').replace(/^storage\./, 'storage.')}`;
        if (!byTable.has(t)) byTable.set(t, new Set());
        byTable.get(t)!.add(m[2].toLowerCase());
      }
    }
    expect(byTable.size).toBeGreaterThan(5);
    for (const [t, cmds] of byTable) {
      expect([...cmds].sort(), t).toEqual(['delete', 'insert', 'select', 'update']);
    }
    expect([...byTable.keys()].some((k) => k.includes('outbound_agents'))).toBe(false);
  });

  it('0401: deals and agent_memory get user_id, a pg_policies drop loop, and OR-ownership policies', () => {
    const s = sql[files[0]];
    expect(s).toMatch(/alter table public\.deals add column if not exists user_id uuid references auth\.users/i);
    expect(s).toMatch(/from pg_policies[\s\S]*tablename in \('deals', 'agent_memory'\)/i);
    expect(s).toMatch(/user_id = \(select auth\.uid\(\)\) or contact_id in \(select id from public\.contacts/i);
    expect(s).toMatch(/set default auth\.uid\(\)/i);
  });

  it('0402: WITH CHECK requires owner on INSERT and UPDATE, narrow exception handling, lock timeout, extensions schema', () => {
    const s = sql[files[1]];
    const checks = s.match(/with check \([\s\S]*?\);/gi) ?? [];
    expect(checks.length).toBe(2);
    for (const c of checks) {
      expect(c).toMatch(/user_id = \(select auth\.uid\(\)\)/i);
      expect(c).not.toMatch(/user_id is null/i);
      expect(c).toMatch(/contact_id is null or contact_id in/i);
    }
    expect(s).toMatch(/exception\s+when exclusion_violation or check_violation or invalid_object_definition/i);
    expect(s).not.toMatch(/when others/i);
    expect(s).toMatch(/end_time >= start_time/i);
    expect(s).toMatch(/set local lock_timeout = '5s'/i);
    expect(s).toMatch(/btree_gist with schema extensions/i);
    expect(s).toMatch(/alter column user_id set not null/i);
  });

  it('0403: user_id NOT NULL is conditional and existing FOR ALL policies are respected', () => {
    const s = sql[files[2]];
    expect(s).toMatch(/null_rows = 0 then[\s\S]*set not null/i);
    expect(s).toMatch(/cmd in \('SELECT', 'ALL'\)/i);
    expect(s).toMatch(/cmd in \('DELETE', 'ALL'\)/i);
  });

  describe('0404', () => {
    const s = () => sql[files[3]];
    it('creates ai_usage_quota with RLS, no policies, and revoked privileges', () => {
      expect(s()).toMatch(/create table if not exists public\.ai_usage_quota[\s\S]*primary key \(user_id, day\)/i);
      expect(s()).toMatch(/alter table public\.ai_usage_quota enable row level security/i);
      expect(s()).toMatch(/revoke all on table public\.ai_usage_quota from public, anon, authenticated/i);
      expect(/create policy[^;]*ai_usage_quota/i.test(s())).toBe(false);
    });
    it('consume_ai_quota is SECURITY DEFINER, uses auth.uid(), pins search_path and is not callable by anon', () => {
      const body = s().slice(s().search(/create or replace function public\.consume_ai_quota/i));
      expect(body).toMatch(/security definer/i);
      expect(body).toMatch(/set search_path = public, pg_temp/i);
      expect(body).toMatch(/v_uid uuid := auth\.uid\(\)/i);
      expect(body).toMatch(/where q\.count < p_limit/i);
      expect(body).toMatch(/revoke all on function public\.consume_ai_quota\(integer\) from public, anon/i);
      expect(body).toMatch(/grant execute on function public\.consume_ai_quota\(integer\) to authenticated/i);
    });
    it('makes the image buckets private', () => {
      expect(s()).toMatch(/update storage\.buckets set public = false where id in \('generated-images', 'generated-thumbnails'\)/i);
    });
    it('replaces the generated_images FOR ALL policy with per-command owner policies', () => {
      expect(s()).toMatch(/on public\.generated_images\s+for insert to authenticated\s+with check \(user_id = \(select auth\.uid\(\)\)\)/i);
    });
    it('outbound_agents is service-role only (all policies dropped, none created)', () => {
      expect(s()).toMatch(/tablename = 'outbound_agents'/i);
      expect(/create policy[^;]*on public\.outbound_agents/i.test(s())).toBe(false);
    });
  });
});
