import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { vi } from 'vitest';

export const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');
export const SECRET = 'test-secret-for-byok-vectors-0123';
export const UA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const UB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Loads a Netlify CommonJS file with stubbed requires; node builtins crypto / async_hooks are real. */
export function loadCjs(file: string, stubs: Record<string, unknown> = {}, cache = new Map<string, any>()): any {
  const path = resolve(FUNCTIONS_DIR, file);
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} as any };
  cache.set(path, module.exports);
  const localRequire = (id: string) => {
    if (id in stubs) return stubs[id];
    if (id.startsWith('./')) {
      const found = [id, `${id}.js`, `${id}.cjs`].find((c) => existsSync(resolve(FUNCTIONS_DIR, c)) && /\.c?js$/.test(c));
      if (!found) throw new Error(`Cannot resolve ${id}`);
      return loadCjs(found, stubs, cache);
    }
    if (id === 'crypto' || id === 'async_hooks') return require(id);
    throw new Error(`Unexpected require in test: ${id}`);
  };
  new Function('require', 'module', 'exports', '__dirname', readFileSync(path, 'utf8'))(localRequire, module, module.exports, dirname(path));
  cache.set(path, module.exports);
  return module.exports;
}

type Row = Record<string, any>;

/** Tiny in-memory stand-in for the service-role Supabase client, covering public.user_api_keys (+ auth). */
export function makeKeyStore(initial: Row[] = []) {
  const rows: Row[] = [...initial];
  const queries: Array<{ op: string; table: string }> = [];
  const failNext = { value: false };

  function from(table: string) {
    const filters: Array<[string, any]> = [];
    let op: 'select' | 'delete' = 'select';
    let cols = '*';
    const match = (r: Row) => filters.every(([c, v]) => r[c] === v);
    const run = () => {
      queries.push({ op, table });
      if (failNext.value) { failNext.value = false; return { data: null, error: { message: 'boom: secret detail' } }; }
      if (table !== 'user_api_keys') return { data: [], error: null };
      if (op === 'delete') {
        for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i])) rows.splice(i, 1);
        return { data: null, error: null };
      }
      const list = rows.filter(match).map((r) => {
        if (cols === '*') return { ...r };
        const out: Row = {};
        for (const c of cols.split(',').map((s) => s.trim())) out[c] = r[c];
        return out;
      });
      return { data: list, error: null };
    };
    const b: any = {
      select: (c?: string) => { cols = c || '*'; return b; },
      eq: (c: string, v: any) => { filters.push([c, v]); return b; },
      delete: () => { op = 'delete'; return b; },
      upsert: async (row: Row) => {
        queries.push({ op: 'upsert', table });
        if (failNext.value) { failNext.value = false; return { error: { message: 'boom: secret detail' } }; }
        const i = rows.findIndex((r) => r['user_id'] === row['user_id'] && r['provider'] === row['provider']);
        if (i >= 0) rows[i] = { ...rows[i], ...row }; else rows.push({ created_at: new Date().toISOString(), ...row });
        return { error: null };
      },
      maybeSingle: async () => { const r = run(); return { data: (r.data && (r.data as Row[])[0]) || null, error: r.error }; },
      then: (res: any, rej?: any) => Promise.resolve().then(run).then(res, rej),
    };
    return b;
  }

  const supabase = { from, rpc: vi.fn(async () => ({ data: true, error: null })) };
  const stubs = {
    './_supabaseClient': {
      supabase,
      getUserClient: (authHeader: string) => ({
        auth: {
          getUser: async () => {
            const m = /^Bearer good-(.+)$/.exec(authHeader || '');
            return m ? { data: { user: { id: m[1] } }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } };
          },
        },
      }),
    },
  };
  return { supabase, rows, queries, stubs, failNext };
}

export const okJson = (body: unknown, status = 200) => ({
  ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null },
});

export const textResponse = (text = 'hello') => okJson({
  id: 'resp_1', status: 'completed', model: 'm',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
});

export const authHeader = (init: any) => (init && init.headers && (init.headers.Authorization || init.headers.authorization)) || '';

export const event = (userId: string | null, body: unknown) => ({
  httpMethod: 'POST',
  headers: userId ? { authorization: `Bearer good-${userId}` } : {},
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
