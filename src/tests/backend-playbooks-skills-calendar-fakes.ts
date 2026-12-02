// @ts-nocheck
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';

export const FUNCTIONS_DIR = resolve(__dirname, '../../netlify/functions');

/** Loads a Netlify CommonJS file; `stubs` replaces require() ids (the package is "type": "module"). */
export function loadCjs(file: string, stubs: Record<string, unknown>, cache = new Map<string, any>()): any {
  const path = resolve(FUNCTIONS_DIR, file);
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} as any };
  cache.set(path, module.exports);
  const localRequire = (id: string) => {
    if (id in stubs) return stubs[id];
    if (id.startsWith('./')) {
      const found = [id, `${id}.js`].find((c) => existsSync(resolve(FUNCTIONS_DIR, c)) && /\.js$/.test(c));
      if (!found) throw new Error(`Cannot resolve ${id}`);
      return loadCjs(found, stubs, cache);
    }
    throw new Error(`Unexpected require in test: ${id}`);
  };
  new Function('require', 'module', 'exports', '__dirname', readFileSync(path, 'utf8'))(localRequire, module, module.exports, dirname(path));
  cache.set(path, module.exports);
  return module.exports;
}

type Row = Record<string, any>;
export type Tables = Record<string, Row[]>;

/** Tiny in-memory PostgREST-like builder: eq/neq/gte/lte/in/order/limit/maybeSingle, inner join on contacts. */
export function createFakeSupabase(tables: Tables) {
  let seq = 0;
  const calls: Array<{ table: string; op: string; row?: Row }> = [];
  function from(table: string) {
    tables[table] = tables[table] || [];
    const filters: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'insert' | 'update' = 'select';
    let payload: Row = {};
    let orderBy: { col: string; asc: boolean } | null = null;
    let lim = Infinity;
    let joined = false;
    const resolveRow = (r: Row) => (joined && r.contact_id ? { ...r, contacts: tables.contacts.find((c) => c.id === r.contact_id) } : r);
    const get = (r: Row, col: string) => (col.includes('.') ? col.split('.').reduce((o: any, k) => (o == null ? o : o[k]), r) : r[col]);
    const run = () => {
      if (op === 'insert') {
        const row = { id: `${table}-${++seq}`, created_at: new Date().toISOString(), ...payload };
        tables[table].push(row);
        calls.push({ table, op, row });
        return { data: [row], error: null };
      }
      let rows = tables[table].map(resolveRow);
      if (joined) rows = rows.filter((r) => r.contacts);
      rows = rows.filter((r) => filters.every((f) => f(r)));
      if (op === 'update') {
        for (const r of rows) { const orig = tables[table].find((x) => x.id === r.id)!; Object.assign(orig, payload); }
        calls.push({ table, op, row: payload });
        return { data: rows.map((r) => ({ ...tables[table].find((x) => x.id === r.id) })), error: null };
      }
      if (orderBy) rows = [...rows].sort((a, b) => (String(a[orderBy!.col]) < String(b[orderBy!.col]) ? -1 : 1) * (orderBy!.asc ? 1 : -1));
      return { data: rows.slice(0, lim), error: null };
    };
    const q: any = {
      select: (cols?: string) => { if (cols && cols.includes('!inner')) joined = true; return q; },
      insert: (row: Row) => { op = 'insert'; payload = row; return q; },
      update: (row: Row) => { op = 'update'; payload = row; return q; },
      eq: (c: string, v: any) => { filters.push((r) => get(r, c) === v); return q; },
      neq: (c: string, v: any) => { filters.push((r) => get(r, c) !== v); return q; },
      gte: (c: string, v: any) => { filters.push((r) => String(get(r, c)) >= v); return q; },
      lte: (c: string, v: any) => { filters.push((r) => String(get(r, c)) <= v); return q; },
      in: (c: string, v: any[]) => { filters.push((r) => v.includes(get(r, c))); return q; },
      order: (col: string, o?: { ascending?: boolean }) => { orderBy = { col, asc: o?.ascending !== false }; return q; },
      limit: (n: number) => { lim = n; return q; },
      maybeSingle: async () => { const r = run(); return { data: (r.data as Row[])[0] ?? null, error: null }; },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  }
  // consume_ai_quota_for: always within quota in these tests
  const rpc = async () => ({ data: true, error: null });
  return { from, calls, rpc };
}

export const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
