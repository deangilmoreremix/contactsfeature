import { DEFAULT_DURATION_MIN, localParts, zonedTimeToUtc } from "./time";

export interface BusyRange { start: string; end: string }

export interface CalendarEventRow {
  id: string;
  contact_id: string | null;
  scheduled_for: string | null;
  start_time?: string | null;
  end_time?: string | null;
  status?: string | null;
  [k: string]: any;
}

/** Effective [start, end) of an event row (legacy rows only have scheduled_for). */
export function eventRange(ev: CalendarEventRow): { start: number; end: number } | null {
  const startIso = ev.start_time || ev.scheduled_for;
  if (!startIso) return null;
  const start = new Date(startIso).getTime();
  if (isNaN(start)) return null;
  const endParsed = ev.end_time ? new Date(ev.end_time).getTime() : NaN;
  const end = !isNaN(endParsed) && endParsed > start ? endParsed : start + DEFAULT_DURATION_MIN * 60000;
  return { start, end };
}

export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Loads the authenticated user's non-cancelled events that may intersect [fromIso, toIso].
 * Scoped through the owning contact (contacts.user_id) and, for rows created by this feature, user_id.
 * `client` is a Supabase client (service role); scoping is enforced here, not by RLS.
 */
export async function fetchUserEvents(
  client: any,
  userId: string,
  fromIso: string,
  toIso: string,
  opts: { contactId?: string; excludeId?: string; padHours?: number } = {}
): Promise<CalendarEventRow[]> {
  const pad = (opts.padHours ?? 12) * 3600000;
  const from = new Date(new Date(fromIso).getTime() - pad).toISOString();
  let q = client
    .from("calendar_events")
    .select("id, contact_id, scheduled_for, start_time, end_time, status, title, description, event_type, join_url, created_by, timezone, contacts!inner(id, name, email, user_id)")
    .eq("contacts.user_id", userId)
    .neq("status", "cancelled")
    .gte("scheduled_for", from)
    .lte("scheduled_for", toIso)
    .order("scheduled_for", { ascending: true });
  if (opts.contactId) q = q.eq("contact_id", opts.contactId);
  const { data, error } = await q;
  if (error) throw new Error(`Failed to load calendar events: ${error.message}`);
  const rows: CalendarEventRow[] = data || [];
  return opts.excludeId ? rows.filter((r) => r.id !== opts.excludeId) : rows;
}

export function findConflicts(events: CalendarEventRow[], startMs: number, endMs: number): CalendarEventRow[] {
  return events.filter((ev) => {
    if (ev.status === "cancelled") return false;
    const r = eventRange(ev);
    return !!r && overlaps(startMs, endMs, r.start, r.end);
  });
}

export interface SlotOptions {
  timezone: string;
  now?: Date | undefined;
  durationMinutes?: number | undefined;
  daysAhead?: number;
  workStartHour?: number;
  workEndHour?: number;
  stepMinutes?: number;
  leadMinutes?: number;
  maxSlots?: number;
}

export interface Slot { start: string; end: string }

/** Free weekday business-hour slots (in `timezone`) that do not overlap `busy`. UTC ISO output. */
export function generateFreeSlots(busy: Array<{ start: number; end: number }>, opts: SlotOptions): Slot[] {
  const now = opts.now || new Date();
  const dur = (opts.durationMinutes || DEFAULT_DURATION_MIN) * 60000;
  const step = (opts.stepMinutes || 30);
  const startH = opts.workStartHour ?? 9;
  const endH = opts.workEndHour ?? 17;
  const earliest = now.getTime() + (opts.leadMinutes ?? 60) * 60000;
  const today = localParts(now, opts.timezone);
  const slots: Slot[] = [];
  for (let i = 0; i <= (opts.daysAhead ?? 14); i++) {
    const day = new Date(Date.UTC(today.y, today.mo - 1, today.d + i));
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    for (let mins = startH * 60; mins + dur / 60000 <= endH * 60; mins += step) {
      const s = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(mins / 60), mins % 60, opts.timezone);
      const sMs = s.getTime();
      if (sMs < earliest) continue;
      const eMs = sMs + dur;
      if (busy.some((b) => overlaps(sMs, eMs, b.start, b.end))) continue;
      slots.push({ start: s.toISOString(), end: new Date(eMs).toISOString() });
      if (opts.maxSlots && slots.length >= opts.maxSlots) return slots;
    }
  }
  return slots;
}
