import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  UUID_RE,
  capString,
  handleError,
  jsonError,
  jsonOk,
  newRequestId,
  preflight,
  readJsonLimited,
  requireUser,
} from "../_shared/auth.ts";

const METHODS = "POST, OPTIONS";
const MAX_BULK = 50;

/**
 * The service client below bypasses RLS, so every statement is scoped manually:
 *  - contact ids are verified against contacts.user_id = caller before any write
 *  - every select/update on autopilot_state / agent_logs / contact_agent_settings carries user_id = caller
 *  - rows are never upserted with onConflict (that could overwrite another owner's user_id);
 *    the caller's own row is looked up first and then updated or inserted.
 */
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return preflight(req, METHODS);
  const requestId = newRequestId();

  try {
    const { user } = await requireUser(req);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

    const body = await readJsonLimited<Record<string, any>>(req, 64_000);
    const action = body?.action;
    const contactId = typeof body?.contactId === "string" ? body.contactId : "";
    const personaId = capString(body?.personaId, 64).replace(/[^\w-]/g, "") || "cold_saas_founder";
    const sequenceLength = Math.min(30, Math.max(1, Math.floor(Number(body?.sequenceLength) || 5)));
    const now = () => new Date().toISOString();

    /** Contact ids (from the given list) that belong to the caller. */
    const ownedContacts = async (ids: string[]): Promise<Set<string>> => {
      const valid = ids.filter((i) => typeof i === "string" && UUID_RE.test(i));
      if (valid.length === 0) return new Set();
      const { data, error } = await db.from("contacts").select("id").in("id", valid).eq("user_id", user.id);
      if (error) throw error;
      return new Set((data ?? []).map((r: { id: string }) => r.id));
    };

    const startOne = async (cId: string, startedBy: string) => {
      // contact_agent_settings: look up the caller's own row, never upsert-overwrite.
      const { data: existingSettings, error: sErr } = await db
        .from("contact_agent_settings")
        .select("id")
        .eq("contact_id", cId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (sErr) throw sErr;
      const settings = {
        autopilot_enabled: true,
        is_enabled: true,
        persona_id: personaId,
        sequence_length: sequenceLength,
        current_step: 0,
        updated_at: now(),
      };
      if (existingSettings) {
        const { error } = await db.from("contact_agent_settings").update(settings).eq("id", existingSettings.id).eq("user_id", user.id);
        if (error) throw error;
      } else {
        const { error } = await db.from("contact_agent_settings").insert({ ...settings, contact_id: cId, user_id: user.id });
        if (error) throw error;
      }

      const { data: existingState, error: stErr } = await db
        .from("autopilot_state")
        .select("id")
        .eq("lead_id", cId)
        .eq("agent_type", "sdr_autopilot")
        .eq("user_id", user.id)
        .maybeSingle();
      if (stErr) throw stErr;
      if (existingState) {
        const { error } = await db
          .from("autopilot_state")
          .update({ status: "active", next_action_at: now(), persona_id: personaId, updated_at: now() })
          .eq("id", existingState.id)
          .eq("user_id", user.id);
        if (error) throw error;
      } else {
        const { error } = await db.from("autopilot_state").insert({
          lead_id: cId,
          agent_type: "sdr_autopilot",
          status: "active",
          current_stage: "cold_email",
          follow_up_count: 0,
          total_emails_sent: 0,
          persona_id: personaId,
          user_id: user.id,
          next_action_at: now(),
          state_json: { initialized: true, started_by: startedBy },
        });
        if (error) throw error;
      }
    };

    if (action === "status") {
      const { data: states, error } = await db
        .from("autopilot_state")
        .select("*, contacts!autopilot_state_lead_id_fkey!inner(firstname, name, email, company, user_id)")
        .eq("user_id", user.id)
        .eq("contacts.user_id", user.id)
        .order("updated_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      // Do not echo the owner column of the joined contact.
      const cleaned = (states ?? []).map((s: any) => {
        if (s?.contacts && typeof s.contacts === "object") {
          const { user_id: _omit, ...rest } = s.contacts;
          return { ...s, contacts: rest };
        }
        return s;
      });
      return jsonOk({ states: cleaned }, req);
    }

    if (action === "logs") {
      let query = db.from("agent_logs").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(50);
      if (contactId) {
        if (!UUID_RE.test(contactId)) return jsonError(400, "Invalid contactId", requestId, req);
        query = query.eq("contact_id", contactId);
      }
      const { data: logs, error } = await query;
      if (error) throw error;
      return jsonOk({ logs: logs || [] }, req);
    }

    if (["start", "pause", "resume", "stop"].includes(action)) {
      if (!contactId || !UUID_RE.test(contactId)) return jsonError(400, "contactId is required", requestId, req);
      const owned = await ownedContacts([contactId]);
      if (!owned.has(contactId)) return jsonError(404, "Contact not found or unauthorized", requestId, req);

      if (action === "start") {
        await startOne(contactId, "user");
        return jsonOk({ success: true, contactId, action: "started" }, req);
      }

      if (action === "pause") {
        const { error } = await db.from("autopilot_state").update({ status: "paused", updated_at: now() }).eq("lead_id", contactId).eq("user_id", user.id);
        if (error) throw error;
        return jsonOk({ success: true, contactId, action: "paused" }, req);
      }

      if (action === "resume") {
        const { error } = await db
          .from("autopilot_state")
          .update({ status: "active", next_action_at: now(), updated_at: now() })
          .eq("lead_id", contactId)
          .eq("user_id", user.id);
        if (error) throw error;
        return jsonOk({ success: true, contactId, action: "resumed" }, req);
      }

      // stop
      const { error: stopErr } = await db.from("autopilot_state").update({ status: "stopped", updated_at: now() }).eq("lead_id", contactId).eq("user_id", user.id);
      if (stopErr) throw stopErr;
      const { error: setErr } = await db
        .from("contact_agent_settings")
        .update({ autopilot_enabled: false, is_enabled: false, updated_at: now() })
        .eq("contact_id", contactId)
        .eq("user_id", user.id);
      if (setErr) throw setErr;
      return jsonOk({ success: true, contactId, action: "stopped" }, req);
    }

    if (action === "bulk_start") {
      const ids: string[] = Array.isArray(body?.contactIds) ? body.contactIds.filter((x: unknown) => typeof x === "string").slice(0, MAX_BULK) : [];
      if (ids.length === 0) return jsonError(400, "contactIds is required", requestId, req);
      const owned = await ownedContacts(ids);

      const results: Array<{ contactId: string; success: boolean; error?: string }> = [];
      for (const cId of ids) {
        if (!owned.has(cId)) {
          results.push({ contactId: cId, success: false, error: "Contact not found or unauthorized" });
          continue;
        }
        try {
          await startOne(cId, "bulk");
          results.push({ contactId: cId, success: true });
        } catch (err) {
          console.error(`[sdr-autopilot] ${requestId} bulk_start failed for ${cId}:`, err);
          results.push({ contactId: cId, success: false, error: "Failed to start autopilot" });
        }
      }
      return jsonOk({ success: true, results }, req);
    }

    return jsonError(400, "Invalid action. Use: status, logs, start, pause, resume, stop, bulk_start", requestId, req);
  } catch (err) {
    return handleError(err, requestId, "sdr-autopilot", req);
  }
});
