// @vitest-environment node
/**
 * semantic-search only QUERIES the index (indexing is a background batch job, see ai-index-scheduled): it must never scan
 * the owner's contacts, must return matches for any contact (also beyond the first 2,000), report `pending` from the
 * unindexed_contact_count RPC, and bootstrap a brand-new (empty) index inline with a bounded number of contacts.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

(globalThis as any).awslambda = undefined;
const require = createRequire(import.meta.url);

const N = 2500;
const pad = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const contacts = Array.from({ length: N }, (_, i) => ({ id: pad(i), user_id: 'u1', name: `Person ${i}`, company: `Co ${i}`, deleted_at: null, updated_at: `2026-01-01T00:${String(i % 60).padStart(2, '0')}` }));
let indexed = 0;
let pendingRpc: number | null = 0;
let rpcCalls: string[] = [];
const upserts: any[][] = [];
const embedCalls: string[][] = [];
const queries: Array<{ table: string; limit?: number; head?: boolean }> = [];

function fakeSupabase() {
  const from = (table: string) => {
    let data: any[] = table === 'contacts' ? [...contacts] : [];
    let limit: number | undefined; let head = false;
    const q: any = {
      select: (_c?: string, opts?: any) => { head = !!(opts && opts.head); return q; },
      is: () => q,
      eq: (k: string, v: unknown) => { data = data.filter((r) => r[k] === v); return q; },
      in: (k: string, v: unknown[]) => { data = data.filter((r) => v.includes(r[k])); return q; },
      order: () => q,
      limit: (n: number) => { limit = n; return q; },
      upsert: (rows: any[]) => { upserts.push(rows); return Promise.resolve({ error: null }); },
      then: (res: any, rej: any) => { queries.push({ table, limit, head }); return Promise.resolve(
        head ? { count: table === 'contact_embeddings' ? indexed : data.length, error: null } : { data: data.slice(0, limit), error: null },
      ).then(res, rej); },
    };
    return q;
  };
  return { from };
}

const MATCH_ID = pad(2400); // far past the old 2,000 cut-off
beforeAll(() => {
  process.env.OPENAI_API_KEY = 'test';
  const sc = path.resolve('netlify/functions/_supabaseClient.js');
  const userClient = {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    rpc: async (name: string) => {
      rpcCalls.push(name);
      return name === 'match_contacts' ? { data: [{ contact_id: MATCH_ID, similarity: 0.9 }], error: null } : { data: pendingRpc, error: null };
    },
  };
  require.cache[sc] = { id: sc, filename: sc, loaded: true, exports: { supabase: fakeSupabase(), getUserClient: () => userClient } } as any;
  const responses = require('../netlify/functions/_responses.js');
  responses.embed = async (texts: string[]) => { embedCalls.push(texts); return texts.map(() => [0.1, 0.2]); };
});

beforeEach(() => { indexed = 0; pendingRpc = 0; rpcCalls = []; upserts.length = 0; embedCalls.length = 0; queries.length = 0; });

const search = async (query = 'person') => {
  const { handler } = require('../netlify/functions/semantic-search.js');
  const res = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify({ query }) });
  return { res, body: JSON.parse(res.body) };
};

describe('semantic-search (query-only path)', () => {
  it('with an existing index: embeds only the query, never scans contacts, returns a match beyond the first 2,000 and the pending count', async () => {
    indexed = 1200; pendingRpc = 1300;
    const { res, body } = await search();
    expect(res.statusCode).toBe(200);
    expect(embedCalls).toEqual([['person']]); // just the query
    expect(upserts).toHaveLength(0);
    // no contacts page scan: the only contacts read is the by-id load of the matches
    expect(queries.filter((x) => x.table === 'contacts')).toHaveLength(1);
    expect(rpcCalls).toEqual(['match_contacts', 'unindexed_contact_count']);
    expect(body).toMatchObject({ embedded: 0, pending: 1300 });
    expect(body.truncated).toBeUndefined();
    expect(body.results).toHaveLength(1);
    expect(body.results[0].contact.id).toBe(MATCH_ID);
    expect(body.results[0].score).toBe(0.9);
  });

  it('empty index (new user): embeds a bounded newest slice inline once, then queries', async () => {
    indexed = 0; pendingRpc = N - 64;
    const { body } = await search();
    expect(embedCalls).toHaveLength(2);
    expect(embedCalls[0]).toHaveLength(64); // bootstrap batch, not all 2,500
    expect(embedCalls[1]).toEqual(['person']);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toHaveLength(64);
    expect(body).toMatchObject({ embedded: 64, pending: N - 64 });
  });

  it('a failed pending count does not fail the search (pending 0)', async () => {
    indexed = 5; pendingRpc = null;
    const { res, body } = await search();
    expect(res.statusCode).toBe(200);
    expect(body.pending).toBe(0);
  });

  it('rejects a too-short query', async () => {
    const { res } = await search('a');
    expect(res.statusCode).toBe(400);
  });
});
