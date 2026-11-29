// @vitest-environment node
/** Every Supabase client SmartCRM creates must honour the configured schema (public by default, `smartcrm` when sharing a project). */
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, '..');

/** Every balanced `createClient(...)` call in a source text. */
function createClientCalls(src: string): string[] {
  const calls: string[] = [];
  let i = 0;
  for (;;) {
    const at = src.indexOf('createClient(', i);
    if (at < 0) return calls;
    let depth = 0; let j = at + 'createClient'.length; let quote: string | null = null;
    for (; j < src.length; j++) {
      const c = src[j]!;
      if (quote) { if (c === '\\') j++; else if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
    }
    calls.push(src.slice(at, j + 1));
    i = j + 1;
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p, out); } else if (/\.(ts|tsx|js)$/.test(f)) out.push(p);
  }
  return out;
}

describe('edge functions', () => {
  const files = walk(path.join(root, 'supabase/functions')).filter((f) => !f.includes('/_shared/') && !f.endsWith('.test.ts'));
  it('every createClient call passes the configured schema', () => {
    const bad: string[] = [];
    let total = 0;
    for (const f of files) {
      for (const call of createClientCalls(readFileSync(f, 'utf8'))) {
        total++;
        if (!call.includes("Deno.env.get('SUPABASE_SCHEMA')")) bad.push(`${path.relative(root, f)}: ${call.slice(0, 60)}`);
      }
    }
    expect(total).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});

describe('browser and realtime', () => {
  it('browser clients and realtime subscriptions use SUPABASE_SCHEMA, not a hard-coded public', () => {
    for (const f of ['src/lib/supabase.ts', 'src/services/supabaseClient.ts']) expect(readFileSync(path.join(root, f), 'utf8')).toContain('db: { schema: SUPABASE_SCHEMA');
    for (const f of ['src/hooks/useRealtimeSync.ts', 'src/contexts/CommunicationContext.tsx']) {
      const src = readFileSync(path.join(root, f), 'utf8');
      expect(src).not.toContain("schema: 'public'");
      expect(src).toContain('schema: SUPABASE_SCHEMA');
    }
  });
});

describe('netlify shared client', () => {
  const file = path.join(root, 'netlify/functions/_supabaseClient.js');
  const calls: any[] = [];
  afterEach(() => { delete require.cache[file]; delete process.env.SUPABASE_SCHEMA; calls.length = 0; });

  const load = (schema?: string) => {
    process.env.SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
    if (schema === undefined) delete process.env.SUPABASE_SCHEMA; else process.env.SUPABASE_SCHEMA = schema;
    const sb = require.resolve('@supabase/supabase-js');
    const original = require.cache[sb];
    require.cache[sb] = { id: sb, filename: sb, loaded: true, exports: { createClient: (_u: string, _k: string, opts: any) => { calls.push(opts); return {}; } } } as any;
    delete require.cache[file];
    const mod = require(file);
    mod.getUserClient('Bearer x');
    if (original) require.cache[sb] = original; else delete require.cache[sb];
    return mod;
  };

  it('defaults to public for the service client and user clients', () => {
    load();
    expect(calls.map((c) => c.db.schema)).toEqual(['public', 'public']);
  });

  it('uses SUPABASE_SCHEMA when set', () => {
    const mod = load('smartcrm');
    expect(calls.map((c) => c.db.schema)).toEqual(['smartcrm', 'smartcrm']);
    expect(mod.SCHEMA).toBe('smartcrm');
  });
});
