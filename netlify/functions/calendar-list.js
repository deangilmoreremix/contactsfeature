// POST { from?: ISO, to?: ISO, contactId?: uuid, limit?: number, demo?: boolean }
// -> { events: [{ id, contact_id, datetime, end_time, status, title, timezone, contacts: { id, name, email } }], from, to, demo? }
const { supabase } = require('./_supabaseClient');
const { failure } = require('./_errors');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { isDemoRequest } = require('./_demo');
const { fetchUserEvents } = require('../../lib/calendar/availability');

const DAY = 86400000;

function toEvent(row) {
  const c = row.contacts || {};
  return {
    id: row.id,
    contact_id: row.contact_id,
    datetime: row.start_time || row.scheduled_for,
    end_time: row.end_time || null,
    status: row.status,
    title: row.title || null,
    timezone: row.timezone || null,
    contacts: { id: c.id, name: c.name || null, email: c.email || null },
  };
}

exports.handler = withAuth(async (event, user) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  const now = new Date();
  const from = body.from ? new Date(body.from) : now;
  const to = body.to ? new Date(body.to) : new Date(now.getTime() + 90 * DAY);
  if (isNaN(from.getTime()) || isNaN(to.getTime())) return errorResponse(400, 'from/to must be ISO datetimes');
  if (to <= from) return errorResponse(400, 'to must be after from');
  if (to.getTime() - from.getTime() > 400 * DAY) return errorResponse(400, 'Range too large (max 400 days)');
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || 200, 1), 500);

  if (isDemoRequest(body)) {
    const at = (d, h) => new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + d, h)).toISOString();
    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        demo: true,
        from: from.toISOString(),
        to: to.toISOString(),
        events: [
          { id: 'demo-event-1', contact_id: 'demo-contact-1', datetime: at(1, 15), end_time: at(1, 16), status: 'scheduled', title: 'Demo discovery call', timezone: 'UTC', contacts: { id: 'demo-contact-1', name: 'Demo Contact', email: 'demo@example.com' } },
        ],
      }),
    };
  }

  try {
    const rows = await fetchUserEvents(supabase, user.id, from.toISOString(), to.toISOString(), {
      contactId: typeof body.contactId === 'string' && body.contactId ? body.contactId : undefined,
      padHours: 0,
    });
    const events = rows.slice(0, limit).map(toEvent);
    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify({ events, from: from.toISOString(), to: to.toISOString() }) };
  } catch (err) {
    console.error('[calendar-list]', err);
    return failure('calendar-list', err, 'Failed to load events');
  }
});
