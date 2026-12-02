// POST { action?: 'schedule'|'propose'|'reschedule'|'cancel', contactId, datetime?, timezone?, durationMinutes?,
//        title?, description?, notify?, eventId?, demo? }
//  schedule (default): with datetime -> { event, notified, notification }; without datetime -> { event: null, proposals, source }
//    (nothing is booked until the user picks a time). 409 when the time overlaps another event of the user.
//  propose: { proposals: [{start, end, reason?}], source: 'ai'|'availability', timezone }
//  reschedule: { eventId, datetime }  cancel: { eventId }
// Demo (body.demo === true or a mock contact): flagged `demo: true`, no OpenAI call, no DB writes.
const { supabase } = require('./_supabaseClient');
const { failure } = require('./_errors');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { isDemoRequest } = require('./_demo');
const responses = require('./_responses');
const { createResponsesAI } = require('../../lib/skills/ai');
const { parseDateTime, isValidTimezone } = require('../../lib/calendar/time');
const { fetchUserEvents } = require('../../lib/calendar/availability');
const { proposeTimes } = require('../../lib/calendar/proposeTimes');
const { scheduleMeeting, CalendarError } = require('../../lib/calendar/scheduleMeeting');
const { rescheduleMeeting } = require('../../lib/calendar/rescheduleMeeting');
const { cancelMeeting } = require('../../lib/calendar/cancelMeeting');

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

function shape(ev, contact) {
  if (!ev) return null;
  return {
    id: ev.id,
    contact_id: ev.contact_id,
    datetime: ev.start_time || ev.scheduled_for,
    end_time: ev.end_time || null,
    status: ev.status,
    title: ev.title || null,
    timezone: ev.timezone || null,
    contacts: contact ? { id: contact.id, name: contact.name || null, email: contact.email || null } : undefined,
  };
}

function notificationPayload(n) {
  return n ? { notified: n.notified, notification: n } : { notified: false, notification: { notified: false, status: 'not_requested', reason: 'notify=false' } };
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  for (const key of ['contactId', 'eventId']) {
    if (body[key] !== undefined && body[key] !== null && (typeof body[key] !== 'string' || body[key].length > 64)) {
      return errorResponse(400, `${key} must be a string of at most 64 characters`);
    }
  }
  if (body.notes !== undefined && body.notes !== null && (typeof body.notes !== 'string' || body.notes.length > 2000)) {
    return errorResponse(400, 'notes must be a string of at most 2000 characters');
  }
  if (body.title !== undefined && body.title !== null && (typeof body.title !== 'string' || body.title.length > 200)) {
    return errorResponse(400, 'title must be a string of at most 200 characters');
  }
  if (body.description !== undefined && body.description !== null && (typeof body.description !== 'string' || body.description.length > 2000)) {
    return errorResponse(400, 'description must be a string of at most 2000 characters');
  }

  const action = body.action || 'schedule';
  if (!['schedule', 'propose', 'reschedule', 'cancel'].includes(action)) return errorResponse(400, 'Unknown action');

  const timezone = body.timezone === undefined || body.timezone === null || body.timezone === '' ? 'UTC' : body.timezone;
  if (!isValidTimezone(timezone)) return errorResponse(400, 'timezone must be a valid IANA timezone, e.g. America/New_York');

  const needsEvent = action === 'reschedule' || action === 'cancel';
  if (needsEvent && !body.eventId) return errorResponse(400, 'eventId is required');
  if (!needsEvent && !body.contactId && !isDemoRequest(body)) return errorResponse(400, 'contactId is required');

  let start = null;
  if (body.datetime !== undefined && body.datetime !== null && body.datetime !== '') {
    start = parseDateTime(body.datetime, timezone);
    if (!start) return errorResponse(400, 'datetime must be an ISO 8601 datetime, e.g. 2026-01-15T15:00:00Z');
  }
  if (action === 'reschedule' && !start) return errorResponse(400, 'datetime is required to reschedule');

  const durationMinutes = body.durationMinutes === undefined ? undefined : parseInt(body.durationMinutes, 10);
  if (durationMinutes !== undefined && (!Number.isFinite(durationMinutes) || durationMinutes < 5 || durationMinutes > 480)) {
    return errorResponse(400, 'durationMinutes must be between 5 and 480');
  }

  // Demo: no OpenAI, no DB.
  if (isDemoRequest(body)) {
    const base = start || new Date(Date.now() + 86400000);
    const demoContact = { id: body.contactId || 'demo', name: (body.contact && body.contact.name) || 'Demo Contact', email: (body.contact && body.contact.email) || 'demo@example.com' };
    if (action === 'propose' || (action === 'schedule' && !start)) {
      const t = (d) => new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + d, 15)).toISOString();
      const e = (d) => new Date(new Date(t(d)).getTime() + 1800000).toISOString();
      return ok({ demo: true, event: null, source: 'demo', timezone, proposals: [0, 1, 2].map((d) => ({ start: t(d), end: e(d), reason: 'Demo data' })) });
    }
    return ok({
      demo: true,
      notified: false,
      notification: { notified: false, status: 'demo', reason: 'Demo mode: nothing was saved or sent' },
      event: { id: `demo-event-${Date.now()}`, contact_id: demoContact.id, datetime: base.toISOString(), status: action === 'cancel' ? 'cancelled' : 'scheduled', title: 'Demo meeting', timezone, contacts: demoContact },
    });
  }

  try {
    if (needsEvent) {
      if (action === 'cancel') {
        const r = await cancelMeeting({ client: supabase, userId: user.id, eventId: body.eventId });
        return ok({ success: true, ...notificationPayload(r.notification) });
      }
      const r = await rescheduleMeeting({ client: supabase, userId: user.id, eventId: body.eventId, newStart: start, timezone, durationMinutes });
      return ok({ event: shape(r.event), ...notificationPayload(r.notification) });
    }

    const { data: contact, error: contactError } = await supabase
      .from('contacts')
      .select('id, name, email, company, title')
      .eq('id', body.contactId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (contactError) return errorResponse(500, 'Failed to load contact');
    if (!contact) return errorResponse(404, 'Contact not found');

    if (action === 'propose' || !start) {
      const now = new Date();
      const events = await fetchUserEvents(supabase, user.id, now.toISOString(), new Date(now.getTime() + 16 * 86400000).toISOString(), { padHours: 0 });
      const result = await proposeTimes({
        contact, events, timezone, durationMinutes, now,
        ai: body.useAi === false ? undefined : createResponsesAI(responses, { userId: user.id }),
      });
      return ok({ event: null, proposals: result.slots, source: result.source, timezone: result.timezone });
    }

    const r = await scheduleMeeting({
      client: supabase, userId: user.id, contact, start, durationMinutes, timezone,
      title: typeof body.title === 'string' ? body.title.slice(0, 200) : undefined,
      description: typeof body.description === 'string' ? body.description.slice(0, 2000) : undefined,
      notify: body.notify !== false,
    });
    return ok({ event: shape(r.event, contact), ...notificationPayload(r.notification) });
  } catch (err) {
    if (err instanceof CalendarError || err.name === 'CalendarError') {
      // CalendarError messages are written by the calendar library (validation / conflicts), never upstream text.
      if (err.statusCode >= 400 && err.statusCode < 500) {
        return { statusCode: err.statusCode, headers: CORS_HEADERS, body: JSON.stringify({ error: err.message, ...(err.details ? { details: err.details } : {}) }) };
      }
    }
    return failure('calendar-schedule', err, 'Calendar request failed');
  }
}, { free: (b) => (b.action || 'schedule') !== 'propose', keys: (b) => (b.useAi === false ? null : ['openai']) });
