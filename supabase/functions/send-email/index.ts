import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  HttpError,
  capString,
  handleError,
  isValidEmail,
  jsonError,
  jsonOk,
  newRequestId,
  preflight,
  readJsonLimited,
  requireUser,
  stripCrLf,
} from "../_shared/auth.ts";

const METHODS = "POST, OPTIONS";
const MAX_SUBJECT = 300;
const MAX_BODY_HTML = 200_000;

/**
 * Records an outbound email for one of the caller's contacts.
 *
 * Security: the sender identity is NEVER taken from the request (from_email / from_name / source / status
 * in the body are ignored). The sender is the verified address configured in SDR_FROM_EMAIL; without it
 * the record is stored as a 'draft' and is not queued. The recipient must be the contact's own address.
 */
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return preflight(req, METHODS);
  const requestId = newRequestId();

  try {
    const { user, userClient } = await requireUser(req);
    const payload = await readJsonLimited<Record<string, unknown>>(req, 300_000);

    const to = capString(payload?.to, 254).trim();
    const subject = stripCrLf(capString(payload?.subject, MAX_SUBJECT));
    const bodyHtml = capString(payload?.body_html, MAX_BODY_HTML);
    const contactId = typeof payload?.contact_id === "string" ? payload.contact_id : "";

    if (!to || !subject || !bodyHtml) {
      return jsonError(400, "Missing required fields: to, subject, body_html", requestId, req);
    }
    if (!isValidEmail(to)) return jsonError(400, "Invalid recipient email address", requestId, req);
    if (!contactId) return jsonError(400, "contact_id is required", requestId, req);

    // Ownership + recipient check through the caller's own (RLS-bound) client.
    const { data: contact, error: contactError } = await userClient
      .from("contacts")
      .select("id, email, user_id")
      .eq("id", contactId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (contactError) {
      console.error(`[send-email] ${requestId} contact lookup failed:`, contactError);
      return jsonError(500, "Internal server error", requestId, req);
    }
    if (!contact) return jsonError(404, "Contact not found", requestId, req);
    if (!contact.email || String(contact.email).trim().toLowerCase() !== to.toLowerCase()) {
      return jsonError(400, "Recipient must match the contact's email address", requestId, req);
    }

    const verifiedSender = (Deno.env.get("SDR_FROM_EMAIL") ?? "").trim();
    const senderConfigured = isValidEmail(verifiedSender);
    const fromEmail = senderConfigured ? verifiedSender : "noreply@smartcrm.app";
    const fromName = (Deno.env.get("SDR_FROM_NAME") ?? "SmartCRM").replace(/[\r\n<>"]/g, "").slice(0, 80) || "SmartCRM";
    const status = senderConfigured ? "queued" : "draft";
    const mailboxKey = capString(payload?.mailbox_key, 64).replace(/[^\w.-]/g, "") || "default";
    const messageId = `msg_${crypto.randomUUID()}`;
    const sentAt = new Date().toISOString();

    const { error: insertError } = await userClient.from("emails").insert({
      contact_id: contact.id,
      from_email: fromEmail,
      to_email: contact.email,
      subject,
      body_html: bodyHtml,
      sent_at: sentAt,
      status,
      mailbox_key: mailboxKey,
      message_id: messageId,
      direction: "outbound",
      source: "sdr_autopilot",
    });
    if (insertError) {
      console.error(`[send-email] ${requestId} insert failed:`, insertError);
      return jsonError(500, "Failed to record email", requestId, req);
    }

    return jsonOk(
      {
        success: true,
        message_id: messageId,
        sent_at: sentAt,
        status,
        recipient: contact.email,
        from: `${fromName} <${fromEmail}>`,
      },
      req,
    );
  } catch (error) {
    return handleError(error, requestId, "send-email", req);
  }
});
