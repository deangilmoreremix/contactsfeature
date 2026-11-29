// @vitest-environment node
/** Mailgun replay protection: a signed (timestamp, token) is accepted once; reuse, DB failure and stale timestamps are rejected. */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import crypto from 'crypto';

const require = createRequire(import.meta.url);
const { verifyInboundEmail, claimMailgunToken } = require('../netlify/functions/_inboundAuth.js');

const SECRET = 'mg-secret';
const env = { MAILGUN_WEBHOOK_SECRET: SECRET } as any;
const sign = (timestamp: string, token: string) => crypto.createHmac('sha256', SECRET).update(timestamp + token).digest('hex');
const body = (ts: number, token: string) => ({ signature: { timestamp: String(ts), token, signature: sign(String(ts), token) } });
const now = () => Math.floor(Date.now() / 1000);

/** Fake supabase table with a primary key on `token`, like inbound_webhook_tokens. */
function fakeDb(opts: { failWith?: string } = {}) {
  const seen = new Set<string>();
  return {
    seen,
    from: () => ({
      insert: async (row: any) => {
        if (opts.failWith) return { error: { code: opts.failWith, message: 'boom' } };
        if (seen.has(row.token)) return { error: { code: '23505', message: 'duplicate key' } };
        seen.add(row.token);
        return { error: null };
      },
      delete: () => ({ lt: async () => ({ error: null }) }),
    }),
  };
}

describe('mailgun replay protection', () => {
  it('a valid signature exposes its token', () => {
    const v = verifyInboundEmail({ headers: {} }, body(now(), 'tok-1'), env);
    expect(v).toEqual({ ok: true, mailgunToken: 'tok-1' });
  });

  it('accepts a token once and rejects the identical replay', async () => {
    const db = fakeDb();
    expect(await claimMailgunToken(db, 'tok-2')).toEqual({ ok: true });
    expect(await claimMailgunToken(db, 'tok-2')).toMatchObject({ ok: false, status: 401, reason: 'Replayed webhook' });
  });

  it('different tokens are independent', async () => {
    const db = fakeDb();
    expect((await claimMailgunToken(db, 'a')).ok).toBe(true);
    expect((await claimMailgunToken(db, 'b')).ok).toBe(true);
  });

  it('fails closed (503) when the table is unavailable', async () => {
    const r = await claimMailgunToken(fakeDb({ failWith: '42P01' }), 'tok-3');
    expect(r).toMatchObject({ ok: false, status: 503 });
  });

  it('a stale timestamp is still rejected before any claim', () => {
    const v = verifyInboundEmail({ headers: {} }, body(now() - 3600, 'tok-4'), env);
    expect(v).toMatchObject({ ok: false, status: 401 });
  });

  it('shared-secret auth carries no token (nothing to claim)', () => {
    const v = verifyInboundEmail({ headers: { 'x-webhook-secret': 's' } }, {}, { INBOUND_EMAIL_WEBHOOK_SECRET: 's' } as any);
    expect(v).toEqual({ ok: true });
  });
});
