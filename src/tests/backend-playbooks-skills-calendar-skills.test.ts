// @ts-nocheck
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadCjs, createFakeSupabase, Tables } from './backend-playbooks-skills-calendar-fakes';
import * as registry from '../../lib/skills/registry';
import * as runSkillMod from '../../lib/skills/runSkill';
import * as aiMod from '../../lib/skills/ai';
import * as demoMod from '../../lib/skills/demo';

const USER = { id: 'user-1' };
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
    '../../lib/skills/ai': aiMod,
    '../../lib/skills/registry': registry,
    '../../lib/skills/runSkill': runSkillMod,
    '../../lib/skills/demo': demoMod,
  };
  return loadCjs('skills-api.js', stubs, new Map()).handler;
}
const call = (handler: any, body: any, auth = true) =>
  handler({ httpMethod: 'POST', headers: auth ? { authorization: 'Bearer t' } : {}, body: JSON.stringify(body) }).then((r: any) => ({ ...r, json: JSON.parse(r.body) }));

beforeEach(() => {
  process.env['OPENAI_API_KEY'] = 'test-key'; process.env['ALLOW_PLATFORM_KEY'] = 'true'; // BYOK dev escape hatch for the pre-flight key check
  createResponse.mockReset();
  authUser = USER;
  tables = {
    contacts: [
      { id: 'c1', user_id: 'user-1', name: 'Ann', company: 'Acme', email: 'ann@acme.com' },
      { id: 'c2', user_id: 'other', name: 'Bob', company: 'Evil' },
    ],
    deals: [{ id: 'd1', user_id: 'user-1', contact_id: 'c1', stage: 'proposal', created_at: '2026-01-01' }],
  };
  fake = createFakeSupabase(tables);
});

describe('skills-api', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await call(load(), { action: 'list' }, false);
    expect(res.statusCode).toBe(401);
  });

  it('lists registry metadata', async () => {
    const res = await call(load(), { action: 'list' });
    expect(res.statusCode).toBe(200);
    expect(res.json.skills.map((s: any) => s.id)).toContain('negotiation');
    expect(res.json.skills[0]).toEqual({ id: expect.any(String), description: expect.any(String) });
  });

  it('validates input', async () => {
    const h = load();
    expect((await call(h, { skillId: 'nope', contactId: 'c1' })).statusCode).toBe(400);
    expect((await call(h, { skillId: 'follow_up' })).statusCode).toBe(400);
    expect((await call(h, { action: 'zzz' })).statusCode).toBe(400);
  });

  it('does not run skills for contacts owned by another user', async () => {
    const res = await call(load(), { skillId: 'follow_up', contactId: 'c2' });
    expect(res.statusCode).toBe(404);
    expect(createResponse).not.toHaveBeenCalled();
  });

  it('runs a text skill through the Responses helper with owned contact and deal', async () => {
    createResponse.mockResolvedValue({ text: 'Hi Ann, following up.' });
    const res = await call(load(), { skillId: 'follow_up', contactId: 'c1', lastMessage: 'later' });
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ skillId: 'follow_up', contactId: 'c1', dealId: 'd1', result: 'Hi Ann, following up.' });
    const opts = createResponse.mock.calls[0][0];
    expect(opts.input).toContain('Acme');
    expect(opts).not.toHaveProperty('temperature');
  });

  it('runs risk_analysis with structured output and clamps the score', async () => {
    createResponse.mockResolvedValue({ text: '{}', json: { risk_score: 140, reason: 'r', next_move: 'n' } });
    const res = await call(load(), { skillId: 'risk_analysis', contactId: 'c1' });
    expect(res.json.result).toEqual({ risk_score: 100, reason: 'r', next_move: 'n' });
    expect(createResponse.mock.calls[0][0].jsonSchema.name).toBe('risk_analysis');
  });

  it('surfaces AI failures instead of fabricating a result', async () => {
    createResponse.mockRejectedValue(Object.assign(new Error('OPENAI_API_KEY is not configured on the server'), { statusCode: 500 }));
    const res = await call(load(), { skillId: 'negotiation', contactId: 'c1' });
    expect(res.statusCode).toBe(500);
    expect(res.json.error).not.toMatch(/OPENAI_API_KEY/); // server config detail is logged, not echoed
    expect(res.json.correlationId).toBeTruthy();
  });

  it('demo requests return flagged output with no AI call and no DB access', async () => {
    const res = await call(load(), { skillId: 'risk_analysis', contactId: 'demo-1', demo: true });
    expect(res.statusCode).toBe(200);
    expect(res.json.demo).toBe(true);
    expect(res.json.result.risk_score).toEqual(expect.any(Number));
    expect(createResponse).not.toHaveBeenCalled();
    expect(fake.calls).toHaveLength(0);
  });

  it('treats mock contacts as demo', async () => {
    const res = await call(load(), { skillId: 'follow_up', contactId: 'x', contact: { dataSource: 'mock', name: 'Mock' } });
    expect(res.json.demo).toBe(true);
    expect(createResponse).not.toHaveBeenCalled();
  });
});
