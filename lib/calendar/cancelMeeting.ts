import { supabase } from "../core/supabaseClient";

export async function cancelMeeting(eventId: string) {
  await supabase
    .from("cf_calendar_events")
    .update({ status: "cancelled" })
    .eq("id", eventId);

  return { success: true };
}
