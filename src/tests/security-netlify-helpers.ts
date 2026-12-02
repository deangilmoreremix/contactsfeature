import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { vi } from 'vitest';

export const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');
export const REPO_ROOT = resolve(__dirname, '../..');

/** Loads a Netlify CommonJS file (the package is "type": "module") with stubbed requires. */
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
  new Function('require', 'module', 'exports', '__dirname', readFileSync(path, 'utf8'))(localRequire, module, module.exports, dirname(path));
  cache.set(path, module.exports);
  return module.exports;
}

type Row = Record<string, any>;
export type Tables = Record<string, Row[]>;

/** SQL LIKE pattern ('%', '_', '\\' escapes) to a case-insensitive RegExp. */
function likeToRegex(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) { out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    if (c === '%') out += '.*';
    else if (c === '_') out += '.';
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

const getPath = (row: Row, col: string): any => {
  // 'settings->agent_control->>inbox' and 'contacts.user_id' style paths
  const parts = col.split(/->>|->|\./).filter(Boolean);
  let cur: any = row;
  for (const p of parts) cur = cur == null ? undefined : cur[p];
  return cur;
};

/**
 * Small in-memory Supabase fake: eq / is / in / lt / lte / ilike / filter / order / limit / select / insert /
 * update / delete / maybeSingle, a `contacts` join for the email queue, a unique index on inbound message ids
 * and the consume_ai_quota_for RPC. Updates are applied synchronously at execution time, which makes
 * "UPDATE ... WHERE status = 'queued'" behave like a real compare-and-set.
 */
export function makeMemDb(tables: Tables, opts: { quotaUsed?: Record<string, number>; failTables?: string[] } = {}) {
  let seq = 0;
  const log: Array<{ table: string; op: string; payload?: any; filters: Array<[string, string, any]> }> = [];
  const quota = opts.quotaUsed || {};
  const rpcCalls: Array<{ fn: string; args: any }> = [];

  function from(table: string) {
    tables[table] = tables[table] || [];
    const filters: Array<[string, string, any]> = [];
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: any = null;
    let returning = false;
    let lim = Infinity;
    let join = false;
    let order: { col: string; asc: boolean } | null = null;

    const match = (row: Row) => filters.every(([col, kind, val]) => {
      const v = getPath(row, col);
      switch (kind) {
        case 'eq': return v === val;
        case 'neq': return v !== val;
        case 'is': return val === null ? v == null : v === val;
        case 'in': return Array.isArray(val) && val.includes(v);
        case 'lt': return v != null && v < val;
        case 'lte': return v != null && v <= val;
        case 'gte': return v != null && v >= val;
        case 'ilike': return typeof v === 'string' && likeToRegex(String(val)).test(v);
        default: return true;
      }
    });

    const withJoin = (row: Row) => {
      if (!join || !row['contact_id']) return row;
      const c = (tables['contacts'] || []).find((x) => x['id'] === row['contact_id']);
      return { ...row, contacts: c || null };
    };

    const run = (): { data: any; error: any } => {
      log.push({ table, op, payload, filters: [...filters] });
      if (opts.failTables?.includes(table)) return { data: null, error: { message: `relation "${table}" is broken (secret detail)` } };
      if (op === 'insert') {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({ id: `${table}-${++seq}`, ...r }));
        for (const r of rows) {
          if (table === 'emails' && r.is_inbound && r.message_id
            && tables['emails'].some((e) => e['is_inbound'] && e['contact_id'] === r.contact_id && e['message_id'] === r.message_id)) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "emails_inbound_message_id_uniq"' } };
          }
        }
        tables[table].push(...rows);
        return { data: returning ? rows : null, error: null };
      }
      const candidates = tables[table].map(withJoin).filter(match);
      if (op === 'update') {
        const hit = candidates.map((c) => tables[table].find((r) => r['id'] === c['id'])!);
        hit.forEach((r) => Object.assign(r, payload));
        return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (op === 'delete') {
        const ids = new Set(candidates.map((c) => c['id']));
        tables[table] = tables[table].filter((r) => !ids.has(r['id']));
        return { data: null, error: null };
      }
      let out = candidates.map((r) => ({ ...r }));
      if (order) out = out.sort((a, b) => (a[order!.col] > b[order!.col] ? 1 : -1) * (order!.asc ? 1 : -1));
      return { data: out.slice(0, lim), error: null };
    };

    const b: any = {
      select: (cols?: string) => { if (op === 'select' && typeof cols === 'string' && cols.includes('contacts!')) join = true; returning = true; return b; },
      insert: (p: any) => { op = 'insert'; payload = p; return b; },
      update: (p: any) => { op = 'update'; payload = p; return b; },
      delete: () => { op = 'delete'; return b; },
      eq: (c: string, v: any) => { filters.push([c, 'eq', v]); return b; },
      neq: (c: string, v: any) => { filters.push([c, 'neq', v]); return b; },
      is: (c: string, v: any) => { filters.push([c, 'is', v]); return b; },
      in: (c: string, v: any[]) => { filters.push([c, 'in', v]); return b; },
      lt: (c: string, v: any) => { filters.push([c, 'lt', v]); return b; },
      lte: (c: string, v: any) => { filters.push([c, 'lte', v]); return b; },
      gte: (c: string, v: any) => { filters.push([c, 'gte', v]); return b; },
      ilike: (c: string, v: any) => { filters.push([c, 'ilike', v]); return b; },
      filter: (c: string, kind: string, v: any) => { filters.push([c, kind, v]); return b; },
      or: () => b,
      order: (col: string, o?: { ascending?: boolean }) => { order = { col, asc: o?.ascending !== false }; return b; },
      limit: (n: number) => { lim = n; return b; },
      maybeSingle: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      single: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      then: (resolveFn: (v: any) => any, rejectFn?: (e: any) => any) => Promise.resolve().then(run).then(resolveFn, rejectFn),
      catch: (fn: (e: any) => any) => Promise.resolve().then(run).catch(fn),
    };
    return b;
  }

  const rpc = async (fn: string, args: any) => {
    rpcCalls.push({ fn, args });
    if (fn !== 'consume_ai_quota_for') return { data: null, error: { message: 'unknown function' } };
    const used = quota[args.p_user] || 0;
    if (used >= args.p_limit) return { data: false, error: null };
    quota[args.p_user] = used + 1;
    return { data: true, error: null };
  };

  return { from, rpc, tables, log, rpcCalls, quota, storage: { from: () => ({}) } };
}

export const U1 = '11111111-1111-4111-8111-111111111111';
export const U2 = '22222222-2222-4222-8222-222222222222';

/** Stubs for ./_supabaseClient where Bearer `good-<userId>` authenticates as that user. */
export function supabaseStubs(db: any) {
  return {
    './_supabaseClient': {
      supabase: db,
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
}

export const post = (handler: any, userId: string | null, body: unknown, extraHeaders: Record<string, string> = {}) =>
  handler({
    httpMethod: 'POST',
    headers: { ...(userId ? { authorization: `Bearer good-${userId}` } : {}), ...extraHeaders },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

export const parse = (res: { body: string }) => JSON.parse(res.body);

export const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });

export function stubFetch(impl: (url: string, init: any) => any) {
  const fetchMock = vi.fn(async (url: string, init: any) => impl(String(url), init));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
