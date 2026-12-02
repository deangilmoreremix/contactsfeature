// @ts-nocheck
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadCjs, createFakeSupabase, Tables } from './backend-playbooks-skills-calendar-fakes';
import * as aiMod from '../../lib/skills/ai';
import * as timeMod from '../../lib/calendar/time';
import * as availMod from '../../lib/calendar/availability';
import * as proposeMod from '../../lib/calendar/proposeTimes';
import * as scheduleMod from '../../lib/calendar/scheduleMeeting';
import * as rescheduleMod from '../../lib/calendar/rescheduleMeeting';
import * as cancelMod from '../../lib/calendar/cancelMeeting';

const createResponse = vi.fn();
let tables: Tables;
let fake: ReturnType<typeof createFakeSupabase>;
let authUser: any;

function stubs() {
  return {
    './_supabaseClient': {
      supabase: fake,
      getUserClient: () => ({ auth: { getUser: async () => ({ data: { user: authUser }, error: authUser ? null : new Error('bad') }) } }),
    },
    './_responses': { createResponse },
    '../../lib/skills/ai': aiMod,
    '../../lib/calendar/time': timeMod,
    '../../lib/calendar/availability': availMod,
    '../../lib/calendar/proposeTimes': proposeMod,
    '../../lib/calendar/scheduleMeeting': scheduleMod,
    '../../lib/calendar/rescheduleMeeting': rescheduleMod,
    '../../lib/calendar/cancelMeeting': cancelMod,
  };
}
const handler = (file: string) => loadCjs(file, stubs(), new Map()).handler;
const call = (h: any, body: any, auth = true) =>
  h({ httpMethod: 'POST', headers: auth ? { authorization: 'Bearer t' } : {}, body: JSON.stringify(body) }).then((r: any) => ({ ...r, json: JSON.parse(r.body) }));

const NOW = new Date('2026-06-01T12:00:00Z'); // Monday
const iso = (s: string) => new Date(s).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  createResponse.mockReset();
  delete process.env.RESEND_API_KEY;
  delete process.env.SENDGRID_API_KEY;
  authUser = { id: 'user-1' };
  tables = {
    contacts: [
      { id: 'c1', user_id: 'user-1', name: 'Ann', email: 'ann@acme.com', company: 'Acme' },
      { id: 'c2', user_id: 'other', name: 'Bob', email: 'bob@x.com' },
      { id: 'c3', user_id: 'user-1', name: 'Cy', email: null },
    ],
    calendar_events: [
      { id: 'e-other', contact_id: 'c2', scheduled_for: '2026-06-03T15:00:00Z', start_time: '2026-06-03T15:00:00Z', end_time: '2026-06-03T15:30:00Z', status: 'scheduled' },
    ],
    emails: [],
  };
  fake = createFakeSupabase(tables);
});
afterEach(() => { vi.useRealTimers(); });

describe('time helpers', () => {
  it('interprets naive datetimes in the given IANA zone and keeps explicit offsets', () => {
    expect(timeMod.parseDateTime('2026-06-02T09:00', 'America/New_York')!.toISOString()).toBe('2026-06-02T13:00:00.000Z');
    expect(timeMod.parseDateTime('2026-01-02T09:00', 'America/New_York')!.toISOString()).toBe('2026-01-02T14:00:00.000Z');
    expect(timeMod.parseDateTime('2026-06-02T09:00:00+02:00')!.toISOString()).toBe('2026-06-02T07:00:00.000Z');
    expect(timeMod.parseDateTime('not a date')).toBeNull();
    expect(timeMod.isValidTimezone('Mars/Base')).toBe(false);
  });
});

describe('calendar-schedule', () => {
  it('401 without auth', async () => {
    expect((await call(handler('calendar-schedule.js'), { contactId: 'c1' }, false)).statusCode).toBe(401);
  });

  it('validates input', async () => {
    const h = handler('calendar-schedule.js');
    expect((await call(h, {})).statusCode).toBe(400);
    expect((await call(h, { contactId: 'c1', datetime: 'garbage' })).statusCode).toBe(400);
    expect((await call(h, { contactId: 'c1', datetime: '2026-06-02T15:00:00Z', timezone: 'Nope/Zone' })).statusCode).toBe(400);
    expect((await call(h, { contactId: 'c1', datetime: '2026-05-01T15:00:00Z' })).statusCode).toBe(400);
  });

  it('refuses contacts owned by someone else', async () => {
    const res = await call(handler('calendar-schedule.js'), { contactId: 'c2', datetime: '2026-06-02T15:00:00Z' });
    expect(res.statusCode).toBe(404);
    expect(tables.calendar_events).toHaveLength(1);
  });

  it('books an event in UTC with timezone and reports honestly that no notification could be sent', async () => {
    const res = await call(handler('calendar-schedule.js'), { contactId: 'c1', datetime: '2026-06-02T09:00', timezone: 'America/New_York' });
    expect(res.statusCode).toBe(200);
    expect(res.json.event).toMatchObject({ contact_id: 'c1', datetime: '2026-06-02T13:00:00.000Z', status: 'scheduled', timezone: 'America/New_York' });
    expect(res.json.notified).toBe(false);
    expect(res.json.notification.status).toBe('not_configured');
    const row = tables.calendar_events.find((e) => e.contact_id === 'c1')!;
    expect(row).toMatchObject({ user_id: 'user-1', scheduled_for: '2026-06-02T13:00:00.000Z', end_time: '2026-06-02T13:30:00.000Z' });
    expect(tables.emails).toHaveLength(0);
  });

  it('queues a confirmation email only when a provider is configured', async () => {
    process.env.RESEND_API_KEY = 're_test';
    const res = await call(handler('calendar-schedule.js'), { contactId: 'c1', datetime: '2026-06-02T15:00:00Z' });
    expect(res.json.notified).toBe(true);
    expect(res.json.notification.status).toBe('queued');
    expect(tables.emails[0]).toMatchObject({ to_email: 'ann@acme.com', status: 'queued', user_id: 'user-1' });
  });

  it('reports no_email for contacts without an address', async () => {
    process.env.RESEND_API_KEY = 're_test';
    const res = await call(handler('calendar-schedule.js'), { contactId: 'c3', datetime: '2026-06-02T15:00:00Z' });
    expect(res.json.notified).toBe(false);
    expect(res.json.notification.status).toBe('no_email');
  });

  it('prevents double-booking overlapping events of the same user (409), including partial overlap', async () => {
    const h = handler('calendar-schedule.js');
    expect((await call(h, { contactId: 'c1', datetime: '2026-06-02T15:00:00Z' })).statusCode).toBe(200);
    const same = await call(h, { contactId: 'c3', datetime: '2026-06-02T15:00:00Z' });
    expect(same.statusCode).toBe(409);
    const partial = await call(h, { contactId: 'c3', datetime: '2026-06-02T15:20:00Z' });
    expect(partial.statusCode).toBe(409);
    const adjacent = await call(h, { contactId: 'c3', datetime: '2026-06-02T15:30:00Z' });
    expect(adjacent.statusCode).toBe(200);
  });

  it('ignores cancelled events and other users\' events when checking overlap', async () => {
    const h = handler('calendar-schedule.js');
    // other user's event at 2026-06-03T15:00Z must not block us
    expect((await call(h, { contactId: 'c1', datetime: '2026-06-03T15:00:00Z' })).statusCode).toBe(200);
    const first = tables.calendar_events.find((e) => e.contact_id === 'c1')!;
    first.status = 'cancelled';
    expect((await call(h, { contactId: 'c3', datetime: '2026-06-03T15:00:00Z' })).statusCode).toBe(200);
  });

  it('without a datetime, proposes free AI-chosen slots and books nothing', async () => {
    createResponse.mockImplementation(async () => ({ json: { picks: [{ index: 0, reason: 'Morning' }, { index: 5, reason: 'Later' }] } }));
    const res = await call(handler('calendar-schedule.js'), { contactId: 'c1', timezone: 'UTC' });
    expect(res.statusCode).toBe(200);
    expect(res.json.event).toBeNull();
    expect(res.json.source).toBe('ai');
    expect(res.json.proposals).toHaveLength(2);
    expect(res.json.proposals[0].start >= '2026-06-01T13:00:00.000Z').toBe(true);
    expect(tables.calendar_events).toHaveLength(1);
    expect(createResponse.mock.calls[0][0].jsonSchema.name).toBe('propose_times');
  });

  it('proposals skip busy slots and weekends (availability mode)', async () => {
    tables.calendar_events.push({ id: 'busy', contact_id: 'c1', scheduled_for: '2026-06-02T09:00:00Z', start_time: '2026-06-02T09:00:00Z', end_time: '2026-06-02T17:00:00Z', status: 'scheduled' });
    const res = await call(handler('calendar-schedule.js'), { action: 'propose', contactId: 'c1', timezone: 'UTC', useAi: false });
    expect(res.json.source).toBe('availability');
    for (const p of res.json.proposals) {
      const d = new Date(p.start);
      expect([0, 6]).not.toContain(d.getUTCDay());
      const busy = d >= new Date('2026-06-02T09:00:00Z') && d < new Date('2026-06-02T17:00:00Z');
      expect(busy).toBe(false);
    }
    expect(createResponse).not.toHaveBeenCalled();
  });

  it('reschedule and cancel enforce ownership and overlap', async () => {
    const h = handler('calendar-schedule.js');
    const booked = await call(h, { contactId: 'c1', datetime: '2026-06-02T15:00:00Z' });
    const id = booked.json.event.id;
    expect((await call(h, { action: 'cancel', eventId: 'e-other' })).statusCode).toBe(404);
    expect((await call(h, { action: 'reschedule', eventId: 'e-other', datetime: '2026-06-04T10:00:00Z' })).statusCode).toBe(404);
    await call(h, { contactId: 'c3', datetime: '2026-06-02T16:00:00Z' });
    expect((await call(h, { action: 'reschedule', eventId: id, datetime: '2026-06-02T16:00:00Z' })).statusCode).toBe(409);
    const moved = await call(h, { action: 'reschedule', eventId: id, datetime: '2026-06-02T18:00:00Z' });
    expect(moved.statusCode).toBe(200);
    expect(moved.json.event.datetime).toBe('2026-06-02T18:00:00.000Z');
    expect((await call(h, { action: 'cancel', eventId: id })).json.success).toBe(true);
    expect(tables.calendar_events.find((e) => e.id === id)!.status).toBe('cancelled');
  });

  it('demo path: flagged, no OpenAI call, no DB writes', async () => {
    const h = handler('calendar-schedule.js');
    const res = await call(h, { contactId: 'demo-1', datetime: '2026-06-02T15:00:00Z', demo: true });
    expect(res.json.demo).toBe(true);
    expect(res.json.notified).toBe(false);
    const prop = await call(h, { contact: { dataSource: 'mock' }, contactId: 'x' });
    expect(prop.json.demo).toBe(true);
    expect(prop.json.proposals).toHaveLength(3);
    expect(createResponse).not.toHaveBeenCalled();
    expect(fake.calls).toHaveLength(0);
  });
});

describe('calendar-list', () => {
  it('401 without auth', async () => {
    expect((await call(handler('calendar-list.js'), {}, false)).statusCode).toBe(401);
  });

  it('returns only the user\'s non-cancelled events in range, shaped for the panel', async () => {
    tables.calendar_events.push(
      { id: 'e1', contact_id: 'c1', scheduled_for: '2026-06-02T15:00:00Z', start_time: '2026-06-02T15:00:00Z', end_time: '2026-06-02T15:30:00Z', status: 'scheduled' },
      { id: 'e2', contact_id: 'c3', scheduled_for: '2026-06-04T15:00:00Z', status: 'scheduled' }, // legacy row without start_time
      { id: 'e3', contact_id: 'c1', scheduled_for: '2026-06-05T15:00:00Z', status: 'cancelled' },
      { id: 'e4', contact_id: 'c1', scheduled_for: '2025-01-05T15:00:00Z', status: 'scheduled' },
    );
    const res = await call(handler('calendar-list.js'), {});
    expect(res.statusCode).toBe(200);
    expect(res.json.events.map((e: any) => e.id)).toEqual(['e1', 'e2']);
    expect(res.json.events[0]).toMatchObject({ datetime: '2026-06-02T15:00:00Z', contacts: { id: 'c1', name: 'Ann', email: 'ann@acme.com' } });
    expect(res.json.events[1].datetime).toBe('2026-06-04T15:00:00Z');
    expect(JSON.stringify(res.json)).not.toContain('user_id');
  });

  it('filters by contact and validates the range', async () => {
    tables.calendar_events.push({ id: 'e1', contact_id: 'c1', scheduled_for: '2026-06-02T15:00:00Z', status: 'scheduled' }, { id: 'e2', contact_id: 'c3', scheduled_for: '2026-06-03T15:00:00Z', status: 'scheduled' });
    const h = handler('calendar-list.js');
    expect((await call(h, { contactId: 'c3' })).json.events.map((e: any) => e.id)).toEqual(['e2']);
    expect((await call(h, { contactId: 'c2' })).json.events).toEqual([]);
    expect((await call(h, { from: 'bad' })).statusCode).toBe(400);
    expect((await call(h, { from: '2026-06-10T00:00:00Z', to: '2026-06-01T00:00:00Z' })).statusCode).toBe(400);
  });

  it('demo returns flagged events without touching the DB', async () => {
    const res = await call(handler('calendar-list.js'), { demo: true });
    expect(res.json.demo).toBe(true);
    expect(res.json.events.length).toBeGreaterThan(0);
    expect(fake.calls).toHaveLength(0);
  });
});
