import { executeTool } from "./mcpExecutor";
import { supabase } from "./supabaseClient";
import { logger } from "./logger";
import { escapeHtml, singleLine } from "./untrusted";

/**
 * The authenticated run context. Tool arguments are chosen by the model and therefore untrusted: the user, the
 * contact and the recipient always come from here, never from the model.
 */
export interface ToolContext {
  userId: string;
  contactId: string;
}

const MAX_SUBJECT = 300;
const MAX_BODY = 10000;

function requireContext(ctx?: ToolContext): ToolContext {
  if (!ctx || !ctx.userId || !ctx.contactId) {
    throw new Error("Tool call refused: no authenticated run context");
  }
  return ctx;
}

/** Overrides every identity field the model might have supplied. */
function bindArgs(args: any, ctx: ToolContext): Record<string, unknown> {
  const clean: Record<string, unknown> = { ...(args && typeof args === "object" ? args : {}) };
  for (const key of ["contact_id", "contactId", "cid", "lead_id", "leadId", "user_id", "userId"]) delete clean[key];
  return { ...clean, contact_id: ctx.contactId, cid: ctx.contactId, lead_id: ctx.contactId, user_id: ctx.userId };
}

async function queueEmail(args: any, ctxIn?: ToolContext): Promise<any> {
  const ctx = requireContext(ctxIn);

  const { data: contact, error: contactError } = await supabase
    .from("contacts")
    .select("id, email, user_id")
    .eq("id", ctx.contactId)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (contactError) {
    logger.error("Failed to verify contact for email", { contactId: ctx.contactId, message: contactError.message });
    throw new Error("Failed to queue email");
  }
  if (!contact || !contact.email) throw new Error("Contact not found or has no email address");

  // The recipient is the owned contact's address; a model-chosen `to` must match it exactly.
  if (typeof args?.to !== "string" || args.to.trim().toLowerCase() !== String(contact.email).trim().toLowerCase()) {
    throw new Error("Emails may only be sent to the contact on file");
  }

  const text = String(args.body_text || args.body || "").slice(0, MAX_BODY);
  const { error } = await supabase.from("emails").insert({
    contact_id: contact.id,
    to_email: contact.email,
    subject: singleLine(args.subject, MAX_SUBJECT),
    // Model output is untrusted: never store model-written markup.
    body_html: escapeHtml(text).replace(/\r?\n/g, "<br>"),
    body_text: text,
    status: "queued",
    agent_type: "sdr",
    is_inbound: false,
    user_id: ctx.userId,
  });

  if (error) {
    logger.error("Failed to queue email", { contactId: contact.id, message: error.message });
    throw new Error("Failed to queue email");
  }

  return { success: true, queued: true, subject: singleLine(args.subject, MAX_SUBJECT) };
}

export async function openaiFunctionRouter(fnName: string, args: any, ctx?: ToolContext): Promise<any> {
  // Never log tool arguments (they contain email bodies / PII).
  logger.info("Routing OpenAI tool call", { fnName });

  switch (fnName) {
    case "save_activity":
      return executeTool("SmartCRMTools", "save_activity", bindArgs(args, requireContext(ctx)));

    case "update_contact_status":
      return executeTool("SmartCRMTools", "update_contact_status", bindArgs(args, requireContext(ctx)));

    case "write_score":
      return executeTool("SmartCRMTools", "write_score", bindArgs(args, requireContext(ctx)));

    case "send_email":
    case "reply_email":
    case "send_sdr_email":
      return queueEmail(args, ctx);

    case "schedule_meeting":
      return executeTool("CalendarTools", "schedule_meeting", bindArgs(args, requireContext(ctx)));

    case "cancel_meeting":
      return executeTool("CalendarTools", "cancel_meeting", bindArgs(args, requireContext(ctx)));

    case "reschedule_meeting":
      return executeTool("CalendarTools", "reschedule_meeting", bindArgs(args, requireContext(ctx)));

    case "send_voice_message":
      return executeTool("VoiceAgent", "send_voice_message", bindArgs(args, requireContext(ctx)));

    case "create_video":
      return executeTool("VideoAgent", "create_video", bindArgs(args, requireContext(ctx)));

    case "compute_deal_risk":
      return executeTool("Analytics", "compute_deal_risk", bindArgs(args, requireContext(ctx)));

    case "trigger_autopilot":
      return executeTool("Agents", "autopilot", bindArgs(args, requireContext(ctx)));

    default:
      logger.warn("Unknown OpenAI function routed", { fnName });
      throw new Error(`Unknown OpenAI function: ${fnName}`);
  }
}
