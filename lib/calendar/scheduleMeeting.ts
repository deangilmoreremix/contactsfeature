import { DEFAULT_DURATION_MIN } from "./time";
import { fetchUserEvents, findConflicts } from "./availability";
import { sendCalendarNotification, NotificationResult } from "./sendCalendarNotification";

export class CalendarError extends Error {
  constructor(message: string, public statusCode: number, public details?: any) {
    super(message);
    this.name = "CalendarError";
  }
}

const EVENT_COLUMNS = "id, contact_id, scheduled_for, start_time, end_time, status, title, description, event_type, timezone, created_by";

export interface ScheduleInput {
  client: any;
  userId: string;
  contact: { id: string; name?: string | null; email?: string | null };
  start: Date;
  durationMinutes?: number;
  timezone: string;
  title?: string;
  description?: string;
  notify?: boolean;
  env?: Record<string, string | undefined> | undefined;
  now?: Date | undefined;
}

/** Maps a unique/exclusion violation from the DB (race with another booking) to a 409. */
function mapInsertError(error: any): never {
  if (error?.code === "23P01" || error?.code === "23505") throw new CalendarError("That time overlaps another meeting", 409);
  throw new CalendarError(`Failed to create calendar event: ${error?.message || "unknown error"}`, 500);
}

/**
 * Creates a calendar event for a contact the caller already verified as owned by `userId`.
 * Refuses (409) any time that overlaps another non-cancelled event of the same user.
 */
export async function scheduleMeeting(input: ScheduleInput): Promise<{ event: any; notification: NotificationResult | null }> {
  const dur = input.durationMinutes || DEFAULT_DURATION_MIN;
  if (dur < 5 || dur > 480) throw new CalendarError("durationMinutes must be between 5 and 480", 400);
  const now = input.now || new Date();
  if (input.start.getTime() < now.getTime()) throw new CalendarError("Meeting time is in the past", 400);

  const end = new Date(input.start.getTime() + dur * 60000);
  const existing = await fetchUserEvents(input.client, input.userId, end.toISOString(), end.toISOString());
  const conflicts = findConflicts(existing, input.start.getTime(), end.getTime());
  if (conflicts.length) {
    throw new CalendarError("That time overlaps an existing meeting", 409, {
      conflicts: conflicts.map((c) => ({ id: c.id, start: c.start_time || c.scheduled_for, end: c.end_time })),
    });
  }

  const { data: event, error } = await input.client
    .from("calendar_events")
    .insert({
      contact_id: input.contact.id,
      user_id: input.userId,
      scheduled_for: input.start.toISOString(),
      start_time: input.start.toISOString(),
      end_time: end.toISOString(),
      title: input.title || `Meeting with ${input.contact.name || "contact"}`,
      description: input.description || null,
      event_type: "meeting",
      status: "scheduled",
      created_by: "calendar_ai",
      timezone: input.timezone,
    })
    .select(EVENT_COLUMNS)
    .maybeSingle();
  if (error) mapInsertError(error);
  if (!event) throw new CalendarError("Failed to create calendar event", 500);

  const notification = input.notify === false ? null : await sendCalendarNotification({
    client: input.client, userId: input.userId, contact: input.contact, kind: "scheduled",
    startIso: input.start.toISOString(), timezone: input.timezone, env: input.env,
  });
  return { event, notification };
}
