// @ts-nocheck
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadCjs, createFakeSupabase, Tables } from './backend-playbooks-skills-calendar-fakes';

const createResponse = vi.fn();
let tables: Tables;
let fake: ReturnType<typeof createFakeSupabase>;
let authUser: any;

function load() {
  const stubs = {
    './_supabaseClient': {
      supabase: fake,
      getUserClient: () => ({ auth: { getUser: async () => ({ data: { user: authUser }, error: authUser ? null : new Error('bad') }) } }),
    },
    './_responses': { createResponse },
  };
  return loadCjs('playbooks-ai.js', stubs, new Map()).handler;
}
const call = (handler: any, body: any, auth = true) =>
  handler({ httpMethod: 'POST', headers: auth ? { authorization: 'Bearer t' } : {}, body: JSON.stringify(body) }).then((r: any) => ({ ...r, json: JSON.parse(r.body) }));

const PLAYBOOK = {
  summary: 'Won on ROI framing.',
  top_scripts: ['Script A'],
  objections: [{ objection: 'Too pricey', response: 'ROI' }],
  followups: [{ when: 'Day 3', channel: 'email', message: 'Check in' }],
};

beforeEach(() => {
  process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true'; // BYOK dev escape hatch for the pre-flight key check
  createResponse.mockReset();
  authUser = { id: 'user-1' };
  tables = {
    contacts: [
      { id: 'c1', user_id: 'user-1', name: 'Ann', company: 'Acme' },
      { id: 'c2', user_id: 'other', name: 'Bob', company: 'Evil' },
    ],
    deals: [
      { id: 'd1', user_id: 'user-1', contact_id: 'c1', stage: 'proposal' },
      { id: 'd2', user_id: 'other', contact_id: 'c2', stage: 'proposal' },
    ],
    adaptive_playbooks: [{ id: 'p-other', user_id: 'other', name: 'Not mine', created_at: '2026-01-01' }],
  };
  fake = createFakeSupabase(tables);
});

describe('playbooks-ai', () => {
  it('401 without a valid session', async () => {
    expect((await call(load(), { contactId: 'c1' }, false)).statusCode).toBe(401);
    authUser = null;
    expect((await call(load(), { contactId: 'c1' })).statusCode).toBe(401);
  });

  it('requires contactId or dealId', async () => {
    expect((await call(load(), {})).statusCode).toBe(400);
  });

  it('enforces ownership of contact and deal', async () => {
    const h = load();
    expect((await call(h, { contactId: 'c2' })).statusCode).toBe(404);
    expect((await call(h, { dealId: 'd2' })).statusCode).toBe(404);
    expect(createResponse).not.toHaveBeenCalled();
  });

  it('generates a structured playbook via the Responses API and does not save by default', async () => {
    createResponse.mockResolvedValue({ text: JSON.stringify(PLAYBOOK), json: PLAYBOOK });
    const res = await call(load(), { dealId: 'd1' });
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ contactId: 'c1', dealId: 'd1', ...PLAYBOOK });
    expect(res.json.saved).toBeUndefined();
    const opts = createResponse.mock.calls[0][0];
    expect(opts.jsonSchema.name).toBe('sales_playbook');
    expect(opts).not.toHaveProperty('temperature');
    expect(fake.calls.filter((c) => c.op === 'insert')).toHaveLength(0);
  });

  it('saves generated playbooks to adaptive_playbooks for the user', async () => {
    createResponse.mockResolvedValue({ text: '', json: PLAYBOOK });
    const res = await call(load(), { contactId: 'c1', save: true });
    expect(res.json.saved).toMatchObject({ id: expect.any(String) });
    const row = tables.adaptive_playbooks.find((r) => r.id === res.json.saved.id)!;
    expect(row.user_id).toBe('user-1');
    expect(row.ai_generated).toBe(true);
  });

  it('save action validates the playbook shape', async () => {
    const h = load();
    expect((await call(h, { action: 'save', playbook: { summary: 1 } })).statusCode).toBe(400);
    const res = await call(h, { action: 'save', name: 'Mine', playbook: PLAYBOOK });
    expect(res.statusCode).toBe(200);
    expect(tables.adaptive_playbooks.some((r) => r.name === 'Mine' && r.user_id === 'user-1')).toBe(true);
  });

  it('lists only the user\'s playbooks', async () => {
    tables.adaptive_playbooks.push({ id: 'p-mine', user_id: 'user-1', name: 'Mine', created_at: '2026-02-01' });
    const res = await call(load(), { action: 'list' });
    expect(res.json.playbooks.map((p: any) => p.id)).toEqual(['p-mine']);
  });

  it('surfaces AI failures', async () => {
    createResponse.mockRejectedValue(Object.assign(new Error('Model did not return valid JSON'), { statusCode: 502 }));
    const res = await call(load(), { contactId: 'c1' });
    expect(res.statusCode).toBe(502);
  });

  it('demo returns flagged content with no AI call and no DB writes', async () => {
    const h = load();
    const gen = await call(h, { contactId: 'demo-1', demo: true });
    expect(gen.json.demo).toBe(true);
    expect((await call(h, { action: 'save', demo: true, playbook: PLAYBOOK })).json.demo).toBe(true);
    expect(createResponse).not.toHaveBeenCalled();
    expect(fake.calls).toHaveLength(0);
  });
});
