import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.3";
import { requireUser } from "../_shared/auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface SendEmailRequest {
  to: string;
  subject: string;
  body_html: string;
  from_name?: string;
  from_email?: string;
  contact_id?: string;
  mailbox_key?: string;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    // Signed-in users only: this queues mail for the caller's own contacts.
    const authed = await requireUser(req, corsHeaders);
    if (authed instanceof Response) return authed;
    const { user, supabase: userClient } = authed;

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const payload: SendEmailRequest = await req.json();

    if (!payload.to || !payload.subject || !payload.body_html) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Missing required fields: to, subject, body_html",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // This function only QUEUES the message. process-email-queue delivers it through the owner's
    // own connected provider (BYOK) and sender; from_email/from_name in the request are ignored.
    if (!payload.contact_id) {
      return new Response(
        JSON.stringify({ success: false, error: "contact_id is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // The caller must be able to see the contact (RLS on the user-scoped client).
    const { data: contact } = await userClient
      .from("cf_contacts")
      .select("id")
      .eq("id", payload.contact_id)
      .maybeSingle();
    if (!contact) {
      return new Response(
        JSON.stringify({ success: false, error: "Contact not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const { data: row, error: insertError } = await supabase
      .from("emails")
      .insert({
        user_id: user.id,
        contact_id: payload.contact_id,
        to_email: payload.to,
        subject: payload.subject,
        body_html: payload.body_html,
        status: "queued",
        mailbox_key: payload.mailbox_key || "default",
        direction: "outbound",
        source: "sdr_autopilot",
      })
      .select("id")
      .maybeSingle();

    if (insertError || !row) {
      return new Response(
        JSON.stringify({ success: false, error: "Could not queue the email" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        queued: true,
        message_id: row.id,
        recipient: payload.to,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Email request failed",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
