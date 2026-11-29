// @vitest-environment node
/** autopilot-scheduled: trashed contacts get no outreach and their autopilot state is paused. */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

(globalThis as any).awslambda = undefined;
const require = createRequire(import.meta.url);

let due: any[] = [];
let contacts: Record<string, any> = {};
const updates: any[] = [];
const stepped: string[] = [];

function fakeDb() {
  return {
    from: (table: string) => {
      const f: Record<string, unknown> = {};
      let upd: any = null;
      const q: any = {
        select: () => q, order: () => q, limit: () => q, lte: () => q,
        eq: (k: string, v: unknown) => { f[k] = v; if (upd) updates.push({ table, patch: upd, where: { ...f } }); return q; },
        update: (patch: any) => { upd = patch; return q; },
        insert: () => ({ catch: () => {} }),
        maybeSingle: async () => ({ data: table === 'contacts' ? contacts[f.id as string] ?? null : { autopilot_enabled: true }, error: null }),
        then: (res: any, rej: any) => Promise.resolve(upd ? { error: null } : { data: due, error: null }).then(res, rej),
      };
      return q;
    },
  };
}

beforeAll(() => {
  const sc = path.resolve('netlify/functions/_supabaseClient.js');
  require.cache[sc] = { id: sc, filename: sc, loaded: true, exports: { supabase: fakeDb() } } as any;
  const ta = path.resolve('netlify/functions/trigger-autopilot.js');
  require.cache[ta] = { id: ta, filename: ta, loaded: true, exports: { runAutopilotStep: async (c: any) => { stepped.push(c.id); } } } as any;
});
beforeEach(() => { due = []; contacts = {}; updates.length = 0; stepped.length = 0; });

describe('autopilot-scheduled', () => {
  it('skips and pauses a trashed contact, still runs a live one', async () => {
    due = [{ id: 's1', lead_id: 'c-live', user_id: 'u1' }, { id: 's2', lead_id: 'c-trash', user_id: 'u1' }];
    contacts = { 'c-live': { id: 'c-live', deleted_at: null }, 'c-trash': { id: 'c-trash', deleted_at: '2026-11-01T00:00:00Z' } };
    const { handler } = require('../netlify/functions/autopilot-scheduled.js');
    const res = await handler({}, {});
    expect(JSON.parse(res.body)).toMatchObject({ ran: 1, skipped: 1, failed: 0 });
    expect(stepped).toEqual(['c-live']);
    const paused = updates.find((u) => u.table === 'autopilot_state');
    expect(paused.patch.status).toBe('paused');
    expect(paused.patch.next_action_at).toBeUndefined(); // due time kept
    expect(paused.where.id).toBe('s2');
  });
});
