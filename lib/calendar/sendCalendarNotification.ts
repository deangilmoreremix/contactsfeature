export type NotificationKind = "scheduled" | "rescheduled" | "cancelled";

export interface NotificationResult {
  /** True only when an email was handed to a configured provider pipeline (queued for sending). */
  notified: boolean;
  status: "queued" | "not_configured" | "no_email" | "failed";
  reason?: string;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Mail headers must never contain line breaks. */
function singleLine(value: unknown): string {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function envOf(env?: Record<string, string | undefined>) {
  return env || (typeof process !== "undefined" ? process.env : {}) || {};
}

/**
 * Queues a meeting email in the `emails` table, which netlify/functions/process-email-queue.js
 * delivers through Resend or SendGrid. If neither provider is configured nothing is queued and the
 * result says so: we never claim a notification that cannot be sent.
 */
export async function sendCalendarNotification(args: {
  client: any;
  userId: string;
  contact: { id: string; name?: string | null; email?: string | null };
  kind: NotificationKind;
  startIso: string;
  timezone?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
}): Promise<NotificationResult> {
  const env = envOf(args.env);
  const { contact } = args;
  if (!contact.email) return { notified: false, status: "no_email", reason: "Contact has no email address" };
  if (!env["RESEND_API_KEY"] && !env["SENDGRID_API_KEY"]) {
    return { notified: false, status: "not_configured", reason: "No email provider configured (set RESEND_API_KEY or SENDGRID_API_KEY)" };
  }

  const tz = args.timezone || "UTC";
  let when = args.startIso;
  try {
    when = new Date(args.startIso).toLocaleString("en-US", { timeZone: tz, dateStyle: "full", timeStyle: "short" }) + ` (${tz})`;
  } catch { /* keep ISO */ }
  const subjects = { scheduled: "Your meeting is scheduled", rescheduled: "Your meeting has been rescheduled", cancelled: "Your meeting has been cancelled" };
  const lines = {
    scheduled: `Your meeting is scheduled for ${when}.`,
    rescheduled: `Your meeting has been moved to ${when}.`,
    cancelled: `Your meeting on ${when} has been cancelled.`,
  };
  const text = `Hi ${singleLine(contact.name) || "there"},\n\n${lines[args.kind]}\n\nIf this does not work for you, just reply to this email.\n`;

  const { error } = await args.client.from("emails").insert({
    contact_id: contact.id,
    from_email: env["SDR_FROM_EMAIL"] || env["FROM_EMAIL"] || "noreply@smartcrm.app",
    to_email: contact.email,
    subject: singleLine(subjects[args.kind]),
    body_text: text,
    // contact.name and the time zone are user-controlled strings: escape before they reach HTML.
    body_html: escapeHtml(text).replace(/\n/g, "<br>"),
    status: "queued",
    is_inbound: false,
    agent_type: "calendar_ai",
    user_id: args.userId,
  });
  if (error) return { notified: false, status: "failed", reason: "Could not queue the notification email" };
  return { notified: true, status: "queued", reason: "Email queued; delivery is handled by the email queue processor" };
}
