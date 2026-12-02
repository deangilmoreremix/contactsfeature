import { DEFAULT_DURATION_MIN } from "./time";
import { eventRange, fetchUserEvents, findConflicts } from "./availability";
import { CalendarError } from "./scheduleMeeting";
import { sendCalendarNotification, NotificationResult } from "./sendCalendarNotification";

/** Loads an event only if its contact belongs to `userId`. */
export async function getOwnedEvent(client: any, userId: string, eventId: string) {
  const { data, error } = await client
    .from("calendar_events")
    .select("id, contact_id, scheduled_for, start_time, end_time, status, timezone, contacts!inner(id, name, email, user_id)")
    .eq("id", eventId)
    .eq("contacts.user_id", userId)
    .maybeSingle();
  if (error) throw new CalendarError(`Failed to load event: ${error.message}`, 500);
  if (!data) throw new CalendarError("Event not found", 404);
  return data;
}

export async function rescheduleMeeting(args: {
  client: any; userId: string; eventId: string; newStart: Date; timezone: string;
  durationMinutes?: number | undefined; env?: Record<string, string | undefined> | undefined; now?: Date | undefined;
}): Promise<{ event: any; notification: NotificationResult }> {
  const ev = await getOwnedEvent(args.client, args.userId, args.eventId);
  if (ev.status === "cancelled") throw new CalendarError("Cancelled events cannot be rescheduled", 409);
  if (args.newStart.getTime() < (args.now || new Date()).getTime()) throw new CalendarError("Meeting time is in the past", 400);

  const old = eventRange(ev);
  const dur = args.durationMinutes || (old ? Math.round((old.end - old.start) / 60000) : DEFAULT_DURATION_MIN);
  const end = new Date(args.newStart.getTime() + dur * 60000);
  const existing = await fetchUserEvents(args.client, args.userId, end.toISOString(), end.toISOString(), { excludeId: ev.id });
  const conflicts = findConflicts(existing, args.newStart.getTime(), end.getTime());
  if (conflicts.length) throw new CalendarError("That time overlaps an existing meeting", 409, { conflicts: conflicts.map((c) => c.id) });

  const { data: updated, error } = await args.client
    .from("calendar_events")
    .update({
      scheduled_for: args.newStart.toISOString(),
      start_time: args.newStart.toISOString(),
      end_time: end.toISOString(),
      timezone: args.timezone,
      status: "rescheduled",
    })
    .eq("id", ev.id)
    .select("id, contact_id, scheduled_for, start_time, end_time, status, timezone")
    .maybeSingle();
  if (error) {
    if (error.code === "23P01") throw new CalendarError("That time overlaps another meeting", 409);
    throw new CalendarError(`Failed to reschedule: ${error.message}`, 500);
  }
  const notification = await sendCalendarNotification({
    client: args.client, userId: args.userId, contact: ev.contacts, kind: "rescheduled",
    startIso: args.newStart.toISOString(), timezone: args.timezone, env: args.env,
  });
  return { event: updated, notification };
}
