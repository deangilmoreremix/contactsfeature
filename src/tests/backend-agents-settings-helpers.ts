import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { vi } from 'vitest';

export const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');

/** Loads a Netlify CommonJS file (the package is "type": "module"), resolving ./ requires and applying stubs. */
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
    if (id === 'crypto') return require('crypto');
    throw new Error(`Unexpected require in test: ${id}`);
  };
  new Function('require', 'module', 'exports', '__dirname', 'Buffer', readFileSync(path, 'utf8'))(
    localRequire, module, module.exports, dirname(path), Buffer
  );
  cache.set(path, module.exports);
  return module.exports;
}

export interface Query {
  table: string;
  op: 'select' | 'insert' | 'update' | 'upsert' | 'delete';
  payload?: any;
  options?: any;
  filters: Array<[string, unknown]>;
}
export type DbResult = { data?: any; error?: { message: string; code?: string } | null };

/** Chainable Supabase fake. `handler` decides every query's result; all queries are recorded in `queries`. */
export function makeDb(handler: (q: Query) => DbResult | Promise<DbResult>) {
  const queries: Query[] = [];
  const result = async (q: Query) => {
    const r = await handler(q);
    return { data: r.data ?? null, error: r.error ?? null };
  };
  const storage = {
    upload: vi.fn(async () => ({ error: null })),
    remove: vi.fn(async () => ({ error: null })),
    createSignedUrl: vi.fn(async (name: string) => ({ data: { signedUrl: `https://cdn.test/signed/${name}?token=t` }, error: null })),
    getPublicUrl: vi.fn((name: string) => ({ data: { publicUrl: `https://cdn.test/${name}` } })),
  };
  const client = {
    queries,
    storage: { from: () => storage },
    storageMock: storage,
    // consume_ai_quota_for: always within quota in these tests
    rpc: async () => ({ data: true, error: null }),
    from(table: string) {
      const q: Query = { table, op: 'select', filters: [] };
      queries.push(q);
      const b: any = {
        select: () => b,
        insert: (p: any) => { q.op = 'insert'; q.payload = p; return b; },
        update: (p: any) => { q.op = 'update'; q.payload = p; return b; },
        upsert: (p: any, o: any) => { q.op = 'upsert'; q.payload = p; q.options = o; return b; },
        delete: () => { q.op = 'delete'; return b; },
        eq: (c: string, v: unknown) => { q.filters.push([c, v]); return b; },
        or: (v: string) => { q.filters.push(['or', v]); return b; },
        order: () => b,
        limit: () => b,
        maybeSingle: () => result(q),
        then: (res: any, rej: any) => result(q).then(res, rej),
      };
      return b;
    },
  };
  return client;
}

export const USER = { id: '11111111-1111-4111-8111-111111111111' };
export const OTHER_USER = '22222222-2222-4222-8222-222222222222';
export const CONTACT_ID = '33333333-3333-4333-8333-333333333333';
export const DEAL_ID = '44444444-4444-4444-8444-444444444444';

/** Loads a function with a fake DB and a controllable auth result. */
export function loadFunction(file: string, db: ReturnType<typeof makeDb>, user: { id: string } | null = USER) {
  const getUser = vi.fn(async () => (user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }));
  const stubs = {
    './_supabaseClient': { supabase: db, getUserClient: () => ({ auth: { getUser } }) },
  };
  const mod = loadCjs(file, stubs, new Map());
  const call = (body: unknown, headers: Record<string, string> = { authorization: 'Bearer t' }, method = 'POST') =>
    mod.handler({ httpMethod: method, headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { handler: mod.handler, call, getUser };
}

export const parse = (res: { body: string }) => JSON.parse(res.body);

/** OpenAI Responses API reply carrying one assistant message. */
export const openAiMessage = (text: string) => ({
  ok: true, status: 200,
  json: async () => ({
    id: 'resp_1', status: 'completed', model: 'test-model',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
  }),
});
