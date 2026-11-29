// @vitest-environment node
/** process-email-queue: an email queued before its contact went to the Trash is parked, never sent. */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

(globalThis as any).awslambda = undefined;
const require = createRequire(import.meta.url);

let queue: any[] = [];
const updates: Array<{ id: string; patch: any }> = [];
const sent: string[] = [];
let selectColumns = '';

function fakeDb() {
  return {
    from: (table: string) => {
      let patch: any = null;
      const q: any = {
        select: (cols: string) => { if (table === 'emails') selectColumns = cols; return q; },
        eq: (k: string, v: unknown) => { if (patch && k === 'id') updates.push({ id: v as string, patch }); return q; },
        or: () => q, lt: () => q, order: () => q, limit: () => q,
        update: (p: any) => { patch = p; return q; },
        insert: () => ({ catch: () => {} }),
        then: (res: any, rej: any) => Promise.resolve(patch ? { error: null } : { data: queue, error: null }).then(res, rej),
      };
      return q;
    },
  };
}

beforeAll(() => {
  const set = (name: string, exports: any) => { const id = path.resolve('netlify/functions', name); require.cache[id] = { id, filename: id, loaded: true, exports } as any; };
  set('_supabaseClient.js', { supabase: fakeDb() });
  set('_messaging/index.js', { sendEmail: async (_u: string, msg: any) => { sent.push(msg.to); return { provider: 'resend', messageId: 'm1' }; } });
  set('_messaging/tracking.js', { injectTracking: (html: string) => html });
  set('_moderation.js', { checkOutbound: async () => ({ ok: true }) });
});
beforeEach(() => { queue = []; updates.length = 0; sent.length = 0; });

const email = (id: string, deletedAt: string | null) => ({
  id, user_id: 'u1', to_email: `${id}@x.io`, subject: 's', body_html: '<p>x</p>', body_text: 'x', send_attempts: 0,
  contacts: { firstname: 'A', deleted_at: deletedAt },
});

describe('process-email-queue and the Trash', () => {
  it('parks mail for a trashed contact as a draft without sending or counting an attempt; sends the rest', async () => {
    queue = [email('live', null), email('trashed', '2026-11-01T00:00:00Z')];
    const { processQueue } = require('../netlify/functions/process-email-queue.js');
    const out = await processQueue();
    expect(sent).toEqual(['live@x.io']);
    expect(out).toMatchObject({ sent: 1, failed: 0, total: 2 });
    expect(out.results.find((r: any) => r.emailId === 'trashed')).toMatchObject({ success: false, skipped: true, reason: 'contact_trashed' });
    const parked = updates.filter((u) => u.id === 'trashed');
    expect(parked).toHaveLength(1); // one update: parked, no send_attempts increment before it
    expect(parked[0]!.patch).toMatchObject({ status: 'draft', error_message: 'Contact is in the trash' });
    expect(parked[0]!.patch.send_attempts).toBeUndefined();
  });

  it('loads the contact\'s deleted_at with the queued emails', async () => {
    const { processQueue } = require('../netlify/functions/process-email-queue.js');
    await processQueue();
    expect(selectColumns).toContain('deleted_at');
  });
});
