// @vitest-environment node
/** ai-index-scheduled: one embeddings batch per user with unindexed contacts, bounded, skipping users with an open batch. */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

(globalThis as any).awslambda = undefined;
const require = createRequire(import.meta.url);

const pad = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let needing: Array<{ id: string; user_id: string }> = [];
let contactRows: any[] = [];
let openBatches: string[] = []; // users with an open embed batch
const inserted: any[] = [];
const created: Array<{ endpoint: string; n: number; metadata: any }> = [];

function fakeDb() {
  return {
    rpc: async (name: string) => (name === 'contacts_needing_embedding' ? { data: needing, error: null } : { data: null, error: { message: 'unknown rpc' } }),
    from: (table: string) => {
      const f: Record<string, any> = {};
      let single = false;
      const q: any = {
        select: () => q, is: () => q, not: () => q, limit: () => q,
        eq: (k: string, v: unknown) => { f[k] = v; return q; },
        in: (k: string, v: unknown[]) => { f[`${k}__in`] = v; return q; },
        insert: (row: any) => { inserted.push({ table, row }); single = true; return q; },
        maybeSingle: async () => ({ data: { id: 'b1', ...inserted[inserted.length - 1].row }, error: null }),
        then: (res: any, rej: any) => {
          let data: any[] = [];
          if (table === 'ai_batches') data = openBatches.includes(f.user_id as string) ? [{ id: 'open' }] : [];
          if (table === 'contacts') data = contactRows.filter((c) => c.user_id === f.user_id && (f.id__in as string[]).includes(c.id));
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

beforeAll(() => {
  process.env.OPENAI_API_KEY = 'test';
  const sc = path.resolve('netlify/functions/_supabaseClient.js');
  require.cache[sc] = { id: sc, filename: sc, loaded: true, exports: { supabase: fakeDb() } } as any;
  const responses = require('../netlify/functions/_responses.js');
  responses.createBatch = async (endpoint: string, reqs: any[], opts: any) => { created.push({ endpoint, n: reqs.length, metadata: opts.metadata }); return { id: `batch_${created.length}`, inputFileId: 'file_1', status: 'validating' }; };
});

beforeEach(() => { needing = []; contactRows = []; openBatches = []; inserted.length = 0; created.length = 0; });

describe('ai-index-scheduled', () => {
  it('starts one embed batch per user and skips users that already have one open', async () => {
    needing = [{ id: pad(1), user_id: 'u1' }, { id: pad(2), user_id: 'u1' }, { id: pad(3), user_id: 'u2' }, { id: pad(4), user_id: 'u3' }];
    contactRows = needing.map((n) => ({ id: n.id, user_id: n.user_id, name: `P${n.id.slice(-2)}`, email: `${n.id.slice(-2)}@x.io`, deleted_at: null }));
    openBatches = ['u2'];
    const { runIndexer } = require('../netlify/functions/ai-index-scheduled.js');
    const out = await runIndexer();
    expect(out).toMatchObject({ users: 3, started: 2 });
    expect(created.map((c) => [c.endpoint, c.n, c.metadata.user_id])).toEqual([['/v1/embeddings', 2, 'u1'], ['/v1/embeddings', 1, 'u3']]);
    expect(inserted.map((i) => [i.table, i.row.user_id, i.row.kind])).toEqual([['ai_batches', 'u1', 'embed'], ['ai_batches', 'u3', 'embed']]);
  });

  it('does nothing without an OpenAI key', async () => {
    const key = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
    try {
      const { runIndexer } = require('../netlify/functions/ai-index-scheduled.js');
      expect(await runIndexer()).toMatchObject({ started: 0 });
      expect(created).toHaveLength(0);
    } finally { process.env.OPENAI_API_KEY = key; }
  });

  it('bounds the users handled per run', async () => {
    needing = Array.from({ length: 30 }, (_, i) => ({ id: pad(i + 1), user_id: `u${i}` }));
    contactRows = needing.map((n) => ({ id: n.id, user_id: n.user_id, name: 'Name', email: 'a@b.io', deleted_at: null }));
    const { runIndexer } = require('../netlify/functions/ai-index-scheduled.js');
    const out = await runIndexer();
    expect(out.started).toBe(20);
  });

  it('is a scheduled-only handler (rejects public HTTP)', async () => {
    const { handler } = require('../netlify/functions/ai-index-scheduled.js');
    const res = await handler({ headers: { 'user-agent': 'curl' } }, {});
    expect(res.statusCode).toBe(401);
  });
});
