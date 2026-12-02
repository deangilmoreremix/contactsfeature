import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createStructured, UNTRUSTED_DATA_NOTICE } from "../_shared/responses.ts";
import { isUserKeyError } from "../_shared/userKeys.ts";
import {
  consumeQuota,
  corsHeaders,
  handleError,
  jsonError,
  newRequestId,
  preflight,
  withCors,
  readJsonLimited,
  requireUser,
} from "../_shared/auth.ts";

/**
 * Generic authenticated agent runner (invoked by AgentButton / ContactAIToolbar when no functionName is given).
 *
 * POST {agentId | functionName, contactId?, dealId?, contact?, input?, demo?}
 *   -> {run, response:{id, agent_id, output_text, tool_calls, metadata}, updates:{insights, tasks}, demo?}
 *
 * - The caller is always the user behind the Authorization token; any `userId` in the body is ignored.
 * - agentId must be a built-in agent below or a row of agent_metadata (looked up by id or name under the user's RLS).
 * - Contact/deal are re-read from the database as the caller (contacts.user_id / deals.user_id); a `contact` object in the
 *   body is only used to read the id and the demo flags, never as grounding data.
 * - `updates` are SUGGESTIONS returned to the UI. Nothing is written to contacts/deals/tasks by this function;
 *   the only write is the agent_runs audit row.
 * - demo:true (or a mock/demo contact) returns flagged sample output with no database or OpenAI calls.
 * Keep BUILTIN_AGENTS ids in sync with netlify/functions/_agentCatalog.js (a vitest asserts it).
 */

const BUILTIN_AGENTS: Record<string, { name: string; role: string }> = {
  "ai-sdr-agent": { name: "AI SDR", role: "an SDR who plans the next outreach step (channel, message angle, timing) for the contact." },
  "ai-dialer-agent": { name: "AI Dialer", role: "a call coach who prepares a call plan, opening, talk track and objection answers for the contact." },
  "signals-agent": { name: "Signals", role: "an analyst who reads the CRM record for buying signals, risks and engagement changes." },
  "lead-db-agent": { name: "Lead DB", role: "a data steward who assesses lead data quality and lists missing fields and enrichment steps." },
  "meetings-agent": { name: "Meetings", role: "a meeting planner who proposes meeting goals, an agenda and scheduling follow-ups." },
  "ai-journeys-agent": { name: "AI Journeys", role: "a journey strategist who maps where the contact or deal is and suggests the next stages." },
  "ai-ae-agent": { name: "AI AE", role: "an account executive advisor who gives deal strategy, risks and next steps." },
  "crm-ops-agent": { name: "CRM Ops", role: "a CRM operations analyst who finds hygiene issues and proposes clean-up tasks." },
  "agent-builder": { name: "Agent Builder", role: "an agent designer who drafts an agent specification (goal, inputs, tools, guardrails) from a plain-language goal." },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const MAX_INPUT_CHARS = 20000;
const MAX_RECORD_CHARS = 30000;

const RESULT_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    output_text: { type: "string" },
    recommended_actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          priority: { type: "string", enum: ["low", "medium", "high"] },
        },
        required: ["title", "description", "priority"],
      },
    },
    insights: {
      type: "array",
      items: { type: "object", properties: { type: { type: "string" }, detail: { type: "string" } }, required: ["type", "detail"] },
    },
  },
  required: ["summary", "output_text", "recommended_actions", "insights"],
};

let currentReq: Request | undefined;
let currentRequestId = "";

function json(body: unknown, status = 200): Response {
  if (status >= 400 && body && typeof body === "object" && "error" in (body as Record<string, unknown>)) {
    return jsonError(status, String((body as Record<string, unknown>).error), currentRequestId, currentReq);
  }
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(currentReq), "Content-Type": "application/json" } });
}

function isDemoRequest(body: any): boolean {
  if (body?.demo === true) return true;
  const c = body?.contact;
  return !!(c && typeof c === "object" && (c.isMockData === true || c.dataSource === "mock" || c.createdBy === "demo"));
}

function clip(value: unknown, max: number): string {
  const s = JSON.stringify(value);
  return s.length > max ? `${s.slice(0, max)}...[truncated]` : s;
}

function demoResponse(agentKey: string, agentName: string, startedAt: number) {
  const now = new Date().toISOString();
  const text = `[Demo] ${agentName} sample output. This is example content for a demo contact; no live analysis was performed and nothing was saved.`;
  return {
    demo: true,
    run: {
      id: `demo-${crypto.randomUUID()}`, agent_id: agentKey, user_id: "demo", input_data: {}, output_data: { output_text: text },
      status: "completed", execution_time_ms: Date.now() - startedAt, created_at: now, completed_at: now,
    },
    response: { id: `demo-${crypto.randomUUID()}`, agent_id: agentKey, output_text: text, tool_calls: [], metadata: { demo: true } },
    updates: {
      insights: [{ type: "demo", data: { detail: "Demo data: example insight" } }],
      tasks: [{ title: "Demo task: follow up this week", priority: "medium" }],
    },
  };
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return preflight(req);
  currentReq = req;
  currentRequestId = newRequestId();
  const requestId = currentRequestId;
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const startedAt = Date.now();
  try {
    const auth = await requireUser(req);
    const user = auth.user;
    const supabase = auth.userClient;

    const body: any = await readJsonLimited(req, 300_000);
    if (!body || typeof body !== "object") return json({ error: "Invalid JSON body" }, 400);

    const agentKey = body.agentId ?? body.functionName;
    if (typeof agentKey !== "string" || !KEY_RE.test(agentKey)) return json({ error: "agentId is required" }, 400);

    for (const k of ["contactId", "dealId"]) {
      if (body[k] != null && (typeof body[k] !== "string" || !UUID_RE.test(body[k]))) return json({ error: `${k} must be a valid UUID` }, 400);
    }
    const input = body.input && typeof body.input === "object" ? body.input : {};
    if (JSON.stringify(input).length > MAX_INPUT_CHARS) return json({ error: "input is too large" }, 400);

    // Allowlist: built-in agents or a row in agent_metadata (readable by authenticated users, written only by service role).
    let agentName: string;
    let role: string;
    const builtin = BUILTIN_AGENTS[agentKey];
    if (builtin) {
      agentName = builtin.name;
      role = builtin.role;
    } else if (isDemoRequest(body)) {
      // Demo: no database access at all.
      agentName = agentKey;
      role = "a demo assistant";
    } else {
      const column = UUID_RE.test(agentKey) ? "id" : "name";
      const { data: meta, error: metaError } = await supabase
        .from("agent_metadata").select("id, name, description").eq(column, agentKey).maybeSingle();
      if (metaError) {
        console.error(`[agent-runner] ${requestId} agent lookup failed:`, metaError);
        return json({ error: "Failed to look up agent" }, 500);
      }
      if (!meta) return json({ error: "Unknown agent" }, 404);
      agentName = meta.name;
      role = `an assistant defined as: ${meta.description || meta.name}`;
    }

    if (isDemoRequest(body)) return json(demoResponse(agentKey, agentName, startedAt));

    // Real run: charge the daily AI quota before any further DB reads or OpenAI calls.
    await consumeQuota(auth);

    const contactId: string | null = body.contactId ?? (typeof body.contact?.id === "string" ? body.contact.id : null);
    if (contactId && !UUID_RE.test(contactId)) return json({ error: "contact.id must be a valid UUID" }, 400);

    let contact: unknown = null;
    if (contactId) {
      const { data, error } = await supabase.from("contacts").select("*").eq("id", contactId).eq("user_id", user.id).maybeSingle();
      if (error) {
        console.error(`[agent-runner] ${requestId} contact load failed:`, error);
        return json({ error: "Failed to load contact" }, 500);
      }
      if (!data) return json({ error: "Contact not found" }, 404);
      contact = data;
    }
    let deal: unknown = null;
    if (body.dealId) {
      // RLS (deals.user_id OR owned contact) already limits this to the caller's deals; the explicit
      // ownership check below is defense in depth and does not depend on the user_id column being populated.
      const { data, error } = await supabase.from("deals").select("*").eq("id", body.dealId).maybeSingle();
      if (error) {
        console.error(`[agent-runner] ${requestId} deal load failed:`, error);
        return json({ error: "Failed to load deal" }, 500);
      }
      if (!data) return json({ error: "Deal not found" }, 404);
      if ((data as any).user_id !== user.id) {
        const dealContactId = (data as any).contact_id;
        const { data: owned } = dealContactId
          ? await supabase.from("contacts").select("id").eq("id", dealContactId).eq("user_id", user.id).maybeSingle()
          : { data: null };
        if (!owned) return json({ error: "Deal not found" }, 404);
      }
      deal = data;
    }

    const instructions =
      `You are ${agentName}, ${role} You work inside a CRM for the user. ` +
      `Use only the supplied contact, deal and input data. If key information is missing, say what is missing instead of inventing facts, ` +
      `figures, names or quotes. summary is one or two sentences; output_text is the finished deliverable; recommended_actions are concrete next steps; ` +
      `insights are short typed observations grounded in the data. ` + UNTRUSTED_DATA_NOTICE;
    const prompt = [
      `Agent: ${agentKey}`,
      `Contact record: ${contact ? clip(contact, MAX_RECORD_CHARS) : "not provided"}`,
      `Deal record: ${deal ? clip(deal, MAX_RECORD_CHARS) : "not provided"}`,
      `User input: ${clip(input, MAX_INPUT_CHARS)}`,
    ].join("\n");

    let result: any;
    let model = "";
    let responseId = "";
    let failure: string | null = null;
    try {
      const out = await createStructured<{
        summary: string; output_text: string;
        recommended_actions: Array<{ title: string; description: string; priority: string }>;
        insights: Array<{ type: string; detail: string }>;
      }>({ userId: user.id, tier: "thinking", instructions, input: prompt, schema: RESULT_SCHEMA, schemaName: "agent_result", maxOutputTokens: 2500 });
      result = out.data;
      model = out.model;
      responseId = out.responseId;
    } catch (err) {
      if (isUserKeyError(err)) throw err; // BYOK: HTTP 402 via handleError (no audit row for a missing key)
      console.error(`[agent-runner] ${requestId} run failed:`, err);
      failure = "Agent run failed";
    }

    // Audit row (best effort: a logging failure is reported in the response, never hidden, and never turns a good run into an error).
    const completedAt = new Date().toISOString();
    const { data: runRow, error: runError } = await supabase.from("agent_runs").insert({
      agent_id: agentKey,
      contact_id: contactId,
      deal_id: body.dealId ?? null,
      user_id: user.id,
      input_data: input,
      output_data: failure ? null : result,
      status: failure ? "failed" : "completed",
      error_message: failure,
      execution_time_ms: Date.now() - startedAt,
      completed_at: completedAt,
    }).select("id, created_at").maybeSingle();

    if (runError) console.error(`[agent-runner] ${requestId} audit row insert failed:`, runError);

    if (failure) {
      return json({ error: "The agent run failed. Please try again." }, 502);
    }

    return json({
      run: {
        id: runRow?.id ?? null, agent_id: agentKey, contact_id: contactId, deal_id: body.dealId ?? null, user_id: user.id,
        input_data: input, output_data: result, status: "completed", execution_time_ms: Date.now() - startedAt,
        created_at: runRow?.created_at ?? completedAt, completed_at: completedAt,
        ...(runError ? { logged: false } : {}),
      },
      response: { id: responseId, agent_id: agentKey, output_text: result.output_text, tool_calls: [], metadata: { summary: result.summary, model } },
      updates: {
        insights: result.insights.map((i: { type: string; detail: string }) => ({ type: i.type, data: { detail: i.detail } })),
        tasks: result.recommended_actions.map((a: { title: string; description: string; priority: "low" | "medium" | "high" }) => ({
          title: a.title, description: a.description, priority: a.priority,
        })),
      },
    });
  } catch (error) {
    return handleError(error, requestId, "agent-runner", req);
  }
}));
