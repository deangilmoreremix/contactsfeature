// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

type Row = Record<string, unknown>;
const rpcCalls: Array<{ fn: string; args: Row }> = [];
const directInserts: string[] = [];
let rpcResult: { data: unknown; error: unknown };

const setupRows = {
  product: { id: 'p1', name: 'Widget', features: [], competitors: [] },
  opportunity: { id: 'o1', product_id: 'p1', value: '500', probability: '0.4', stage: 'prospecting', contact_ids: ['c1'] },
  workflow: { id: 'w1', opportunity_id: 'o1', status: 'active', steps: [{ id: 'email_1', type: 'email', status: 'pending' }], current_step: 0, created_at: 't', updated_at: 't' },
};

const fakeClient = {
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
  rpc: async (fn: string, args: Row) => {
    rpcCalls.push({ fn, args });
    return rpcResult;
  },
  from: (table: string) => ({
    insert: () => {
      directInserts.push(table);
      return { select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
    },
  }),
};

const authed = (body: unknown) => ({
  httpMethod: 'POST',
  headers: { authorization: 'Bearer token' },
  body: JSON.stringify(body),
});

const goodBody = {
  action: 'create-setup',
  product: { name: 'Widget', features: ['a'], user_id: 'attacker' },
  opportunity: { contactIds: ['c1'], value: 500, probability: 0.4, stage: 'prospecting' },
  workflow: { status: 'active', steps: [{ id: 'email_1', type: 'email', status: 'pending' }], currentStep: 0 },
};

beforeAll(() => {
  process.env['SUPABASE_URL'] = 'http://127.0.0.1:1';
  process.env['SUPABASE_ANON_KEY'] = 'anon';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service';
  const supaPath = fnPath('_supabaseClient.js');
  require(supaPath);
  require.cache[supaPath]!.exports = { supabase: fakeClient, getUserClient: () => fakeClient };
});

beforeEach(() => {
  rpcCalls.length = 0;
  directInserts.length = 0;
  rpcResult = { data: setupRows, error: null };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const load = () => require(fnPath('crm-integration.js')).handler;

describe('crm-integration create-setup', () => {
  it('creates product, opportunity and workflow in one RPC call', async () => {
    const res = await load()(authed(goodBody));
    expect(res.statusCode).toBe(200);
    expect(res.headers['Access-Control-Allow-Origin']).toBeDefined();
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.fn).toBe('cf_create_crm_setup');
    expect(directInserts).toEqual([]);
    const body = JSON.parse(res.body);
    expect(body.product).toMatchObject({ id: 'p1', name: 'Widget' });
    expect(body.opportunity).toMatchObject({ id: 'o1', productId: 'p1', value: 500, probability: 0.4 });
    expect(body.workflow).toMatchObject({ id: 'w1', opportunityId: 'o1', status: 'active' });
  });

  it('never sends a caller-supplied user id to the database', async () => {
    await load()(authed(goodBody));
    const args = rpcCalls[0]!.args as Record<string, Row>;
    for (const key of ['p_product', 'p_opportunity', 'p_workflow']) {
      expect(args[key]).not.toHaveProperty('user_id');
    }
    expect(args['p_product']).toMatchObject({ name: 'Widget', features: ['a'] });
    expect(args['p_opportunity']).toMatchObject({ value: 500, stage: 'prospecting', contact_ids: ['c1'] });
  });

  it('rejects invalid input before touching the database', async () => {
    const handler = load();
    const bad = [
      { ...goodBody, product: {} },
      { ...goodBody, opportunity: undefined },
      { ...goodBody, workflow: undefined },
      { ...goodBody, opportunity: { ...goodBody.opportunity, probability: 3 } },
      { ...goodBody, workflow: { steps: [{ id: 'a', type: 'fax' }] } },
    ];
    for (const b of bad) expect((await handler(authed(b))).statusCode).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('reports a database failure without leaking the raw error, and keeps nothing', async () => {
    rpcResult = { data: null, error: { code: '23505', message: 'duplicate key secret_constraint_name' } };
    const res = await load()(authed(goodBody));
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret_constraint_name');
    expect(JSON.parse(res.body)).toEqual({ error: 'Database error' });
    expect(res.headers['Access-Control-Allow-Origin']).toBeDefined();
    expect(directInserts).toEqual([]); // no partial rows written outside the transaction
  });

  it('treats an incomplete RPC result as a failure', async () => {
    rpcResult = { data: { product: setupRows.product }, error: null };
    const res = await load()(authed(goodBody));
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body)).toEqual({ error: 'Database error' });
  });

  it('requires sign-in', async () => {
    const res = await load()({ httpMethod: 'POST', headers: {}, body: JSON.stringify(goodBody) });
    expect(res.statusCode).toBe(401);
    expect(rpcCalls).toEqual([]);
  });
});
