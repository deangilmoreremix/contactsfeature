import { CalendarError } from "./scheduleMeeting";
import { getOwnedEvent } from "./rescheduleMeeting";
import { sendCalendarNotification, NotificationResult } from "./sendCalendarNotification";

export async function cancelMeeting(args: {
  client: any; userId: string; eventId: string; env?: Record<string, string | undefined> | undefined;
}): Promise<{ success: true; notification: NotificationResult | null }> {
  const ev = await getOwnedEvent(args.client, args.userId, args.eventId);
  if (ev.status === "cancelled") return { success: true, notification: null };
  const { error } = await args.client.from("calendar_events").update({ status: "cancelled" }).eq("id", ev.id);
  if (error) throw new CalendarError(`Failed to cancel: ${error.message}`, 500);
  const notification = await sendCalendarNotification({
    client: args.client, userId: args.userId, contact: ev.contacts, kind: "cancelled",
    startIso: ev.start_time || ev.scheduled_for, timezone: ev.timezone || "UTC", env: args.env,
  });
  return { success: true, notification };
}
