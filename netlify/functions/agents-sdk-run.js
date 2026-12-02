/**
 * OpenAI Agents SDK endpoint (additional to the per-agent SDR functions, which stay as they are).
 *
 *   POST /.netlify/functions/agents-sdk-run
 *   { input, contactId?, dealId?, agent?, tier?, maxTurns?, preferences?, demo? }
 *
 * A triage agent hands off to SDR specialists (cold email, follow-up, objection handling, discovery,
 * win-back, reactivation) or to the AE agent (deal analysis, proposal, scheduling). Agents act only through
 * four tools, all scoped to the authenticated user's own rows:
 *   get_contact, get_deal, save_email_draft (status 'draft' only, NEVER sends), schedule_meeting_proposal
 *   (returns proposed times only, writes nothing).
 *
 * The SDK is ESM-only; it is loaded with a dynamic import() so this CommonJS file bundles under Netlify's esbuild.
 * BYOK: each run gets its own Runner + OpenAIProvider built with the authenticated user's OpenAI key (never a
 * process-wide default key, since concurrent requests belong to different users). It uses the Responses API, and
 * tracing export is disabled so CRM data is not uploaded to the OpenAI traces dashboard.
 */
const { supabase } = require('./_supabaseClient');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { serverError, aiError } = require('./_errors');
const { UNTRUSTED_NOTICE, textToSafeHtml } = require('./_untrusted');
const { withAuthQuota } = require('./_quota');
const { resolveTier, resolveOpenAIKey } = require('./_responses');
const { buildSdrSystemPrompt } = require('./_streamingUtils');
const { getGTMPrompt } = require('./_gtmPrompts');
const { AE_INSTRUCTIONS } = require('./run-ae-agent');
const { extractPreferences, buildPreferencesPromptBlock } = require('./_sdrPreferences');
const { isValidUUID, parseBody, sanitizeString } = require('./_validation');
const { isDemoRequest, demoResponse } = require('./_demo');

const MAX_TURNS_CAP = 8;
const MAX_INPUT_CHARS = 4000;
const TIER_NAMES = ['default', 'thinking', 'fast', 'pro'];

/** key -> specialist definition. `gtm` is the _gtmPrompts function key used for framework guidance. */
const SDR_SPECIALISTS = {
  cold_email: {
    name: 'SDR Cold Email Specialist', agentType: 'Cold Email SDR', persona: 'cold_saas_founder', gtm: 'cold-email-sdr',
    description: 'Writes a first-touch cold email to a prospect who has not been contacted yet.',
    task: 'Write a personalized cold email: subject under 60 characters, clear value proposition, soft call to action, under 150 words.',
  },
  follow_up: {
    name: 'SDR Follow-Up Specialist', agentType: 'Follow-Up SDR', persona: null, gtm: 'follow-up-sdr',
    description: 'Writes a follow-up email to a contact who was already contacted but has not replied.',
    task: 'Write a short follow-up that adds new value rather than just "checking in".',
  },
  objection_handler: {
    name: 'SDR Objection Handler', agentType: 'Objection Handler SDR', persona: null, gtm: 'objection-handler-sdr',
    description: 'Responds to an objection the contact raised (price, timing, competitor, need).',
    task: 'Acknowledge the objection, reframe it with evidence, and propose one next step.',
  },
  discovery: {
    name: 'SDR Discovery Specialist', agentType: 'Discovery SDR', persona: 'b2b_saas_sdr', gtm: 'discovery-sdr',
    description: 'Researches and qualifies a lead and prepares discovery questions or a discovery outreach.',
    task: 'Summarise what is known, list qualification gaps, and draft a discovery-oriented message or question list.',
  },
  win_back: {
    name: 'SDR Win-Back Specialist', agentType: 'Win-Back SDR', persona: 'churn_winback', gtm: 'win-back-sdr',
    description: 'Writes a win-back email for a customer who churned or went to a competitor.',
    task: 'Acknowledge the past relationship, address likely reasons for leaving, and offer a reason to return.',
  },
  reactivation: {
    name: 'SDR Reactivation Specialist', agentType: 'Reactivation SDR', persona: null, gtm: 'reactivation-sdr',
    description: 'Reactivates a dormant lead who has been silent for a long time.',
    task: 'Write a light re-engagement message referencing what has changed since last contact.',
  },
};

const TOOL_RULES = `Tool rules:
- Use get_contact / get_deal to read CRM facts; never invent facts that are not in the CRM data or the request.
- Use save_email_draft to save any email you write. It saves a DRAFT for the user to review. You can NEVER send email; never claim an email was sent.
- Use schedule_meeting_proposal only to propose meeting times. It does not book anything.
- If a tool returns an error, report it plainly instead of guessing.
${UNTRUSTED_NOTICE}`;

/* ------------------------------------------------------------------ helpers */

function clampMaxTurns(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1) return MAX_TURNS_CAP;
  return Math.min(n, MAX_TURNS_CAP);
}

function publicContact(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name || [row.firstname, row.lastname].filter(Boolean).join(' ') || null,
    email: row.email || null,
    company: row.company || null,
    title: row.title || null,
    industry: row.industry || null,
    status: row.lead_status || row.status || null,
    interest_level: row.interest_level || null,
    notes: row.notes ? String(row.notes).slice(0, 1000) : null,
  };
}

function publicDeal(row) {
  if (!row) return null;
  return {
    id: row.id,
    contact_id: row.contact_id || null,
    name: row.name || null,
    value: row.value ?? null,
    stage: row.stage || null,
    close_date: row.close_date || null,
    notes: row.notes ? String(row.notes).slice(0, 1000) : null,
  };
}

async function loadOwnedContact(userId, contactId) {
  if (!isValidUUID(contactId)) return { error: 'contactId must be a valid UUID' };
  const { data, error } = await supabase
    .from('contacts').select('*').eq('id', contactId).eq('user_id', userId).maybeSingle();
  if (error) { serverError('agents-sdk-run', error); return { error: 'Database error' }; }
  if (!data) return { error: 'Contact not found' };
  return { row: data };
}

async function loadOwnedDeal(userId, dealId) {
  if (!isValidUUID(dealId)) return { error: 'dealId must be a valid UUID' };
  const { data, error } = await supabase
    .from('deals').select('*').eq('id', dealId).eq('user_id', userId).maybeSingle();
  if (error) { serverError('agents-sdk-run', error); return { error: 'Database error' }; }
  if (!data) return { error: 'Deal not found' };
  return { row: data };
}

/** Business days from `from`, at the given hours (UTC), skipping weekends. Pure: no calendar access. */
function proposeMeetingTimes({ from = new Date(), count = 3, hoursUtc = [15, 18], durationMinutes = 30 } = {}) {
  const out = [];
  const day = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  let guard = 0;
  while (out.length < count && guard++ < 30) {
    day.setUTCDate(day.getUTCDate() + 1);
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const hour = hoursUtc[out.length % hoursUtc.length];
    const start = new Date(day);
    start.setUTCHours(hour, 0, 0, 0);
    out.push({ start: start.toISOString(), end: new Date(start.getTime() + durationMinutes * 60000).toISOString() });
  }
  return out;
}

/* ------------------------------------------------------------------ tools */

/**
 * Builds the SDK tools for one request. Every tool re-checks ownership with user.id (the model supplies ids, so
 * ids are untrusted). `state` collects drafts and a trace of tool calls for the response.
 */
function buildTools(sdk, { user, state, selectedContactId }) {
  const { tool } = sdk;
  const { z } = sdk.zod;
  const track = (name, ok, error) => state.toolCalls.push({ tool: name, ok, ...(error ? { error } : {}) });

  const get_contact = tool({
    name: 'get_contact',
    description: 'Read one of the user\'s own contacts (name, company, title, email, status, notes).',
    parameters: z.object({ contactId: z.string().describe('UUID of the contact') }),
    execute: async ({ contactId }) => {
      const r = await loadOwnedContact(user.id, contactId);
      track('get_contact', !r.error, r.error);
      return r.error ? { error: r.error } : { contact: publicContact(r.row) };
    },
  });

  const get_deal = tool({
    name: 'get_deal',
    description: 'Read one of the user\'s own deals (name, value, stage, close date, notes).',
    parameters: z.object({ dealId: z.string().describe('UUID of the deal') }),
    execute: async ({ dealId }) => {
      const r = await loadOwnedDeal(user.id, dealId);
      track('get_deal', !r.error, r.error);
      return r.error ? { error: r.error } : { deal: publicDeal(r.row) };
    },
  });

  const save_email_draft = tool({
    name: 'save_email_draft',
    description: 'Save an email as a DRAFT for the user to review. This never sends email.',
    parameters: z.object({
      contactId: z.string().describe('UUID of the contact the email is for'),
      subject: z.string().min(1).max(300),
      body: z.string().min(1).max(10000),
    }),
    execute: async ({ contactId, subject, body }) => {
      // When the request was scoped to one contact the model may not write drafts for any other contact.
      if (selectedContactId && String(contactId).toLowerCase() !== String(selectedContactId).toLowerCase()) {
        track('save_email_draft', false, 'contact not selected');
        return { error: 'You may only save drafts for the selected contact' };
      }
      const owned = await loadOwnedContact(user.id, contactId);
      if (owned.error) { track('save_email_draft', false, owned.error); return { error: owned.error }; }
      const { data, error } = await supabase.from('emails').insert({
        contact_id: owned.row.id,
        from_email: process.env.SDR_FROM_EMAIL || 'sdr@smartcrm.ai',
        to_email: owned.row.email || null,
        subject: String(subject).replace(/[\r\n]+/g, ' ').trim(),
        body_text: body,
        body_html: textToSafeHtml(body),
        status: 'draft', // fixed: this tool can only ever create drafts
        is_inbound: false,
        agent_type: 'agents_sdk',
        user_id: user.id,
      }).select('id').maybeSingle();
      if (error) { serverError('agents-sdk-run', error); track('save_email_draft', false, 'database error'); return { error: 'Failed to save draft' }; }
      const draft = { id: (data && data.id) || null, contactId: owned.row.id, subject, status: 'draft' };
      state.drafts.push(draft);
      track('save_email_draft', true);
      return { success: true, status: 'draft', draftId: draft.id, note: 'Saved as a draft. It has NOT been sent.' };
    },
  });

  const schedule_meeting_proposal = tool({
    name: 'schedule_meeting_proposal',
    description: 'Propose candidate meeting times for a contact. Returns suggestions only; nothing is booked or saved.',
    parameters: z.object({
      contactId: z.string().describe('UUID of the contact'),
      meetingType: z.enum(['call', 'meeting', 'demo']),
      durationMinutes: z.number().int().min(15).max(120).optional(),
    }),
    execute: async ({ contactId, meetingType, durationMinutes }) => {
      const owned = await loadOwnedContact(user.id, contactId);
      if (owned.error) { track('schedule_meeting_proposal', false, owned.error); return { error: owned.error }; }
      track('schedule_meeting_proposal', true);
      return {
        meetingType,
        contactId: owned.row.id,
        proposedTimes: proposeMeetingTimes({ durationMinutes: durationMinutes || 30 }),
        note: 'Proposals only (UTC). Nothing has been booked.',
      };
    },
  });

  return { get_contact, get_deal, save_email_draft, schedule_meeting_proposal };
}

/* ------------------------------------------------------------------ agents */

/**
 * Builds triage + specialists. Instructions are async functions so the (network) GTM framework prompt is only
 * fetched for an agent that actually runs.
 */
function buildAgents(sdk, { tools, contact, prefs, tier, triageTier }) {
  const { Agent } = sdk;
  const toolList = [tools.get_contact, tools.get_deal, tools.save_email_draft, tools.schedule_meeting_proposal];
  const specialistSettings = modelSettingsFor(tier);

  const specialists = {};
  for (const [key, def] of Object.entries(SDR_SPECIALISTS)) {
    specialists[key] = new Agent({
      name: def.name,
      handoffDescription: def.description,
      model: tier.model,
      modelSettings: specialistSettings,
      tools: toolList,
      instructions: async () => {
        const gtm = await getGTMPrompt(def.gtm, contact && contact.industry).catch(() => null);
        return [
          buildSdrSystemPrompt({ agentType: def.agentType, persona: def.persona, contact: contact || {}, preferences: prefs }),
          def.task,
          gtm ? `Framework guidance:\n${gtm}` : '',
          buildPreferencesPromptBlock(prefs),
          TOOL_RULES,
        ].filter(Boolean).join('\n\n');
      },
    });
  }

  const ae = new Agent({
    name: 'AE Agent',
    handoffDescription: 'Account Executive: analyses a deal, drafts a proposal or follow-up for a deal, or proposes meeting times.',
    model: tier.model,
    modelSettings: specialistSettings,
    tools: toolList,
    instructions: async () => [
      AE_INSTRUCTIONS,
      'Depending on the request you do one of: (1) deal analysis: read the deal and contact, assess health and risks, give a prioritised action plan; (2) proposal: write a concise proposal email (executive summary, solution, pricing options, next steps) and save it as a draft; (3) scheduling: call schedule_meeting_proposal and present the proposed times.',
      TOOL_RULES,
    ].join('\n\n'),
  });

  const triage = Agent.create({
    name: 'Triage',
    model: triageTier.model,
    modelSettings: modelSettingsFor(triageTier),
    instructions: [
      'You are the SmartCRM sales triage agent. Read the request and hand off to exactly one specialist; do not answer it yourself.',
      'Routing: first outreach -> SDR Cold Email Specialist; no reply after earlier contact -> SDR Follow-Up Specialist; the contact raised an objection -> SDR Objection Handler; qualifying/researching a lead -> SDR Discovery Specialist; churned customer -> SDR Win-Back Specialist; dormant lead -> SDR Reactivation Specialist; deal analysis, proposal or meeting scheduling -> AE Agent.',
    ].join('\n'),
    handoffs: [...Object.values(specialists), ae],
  });

  return { triage, specialists, ae };
}

/** Responses API reasoning effort / mode come from the shared TIERS; store:false matches _responses.js. */
function modelSettingsFor(tier) {
  return {
    reasoning: { effort: tier.effort, ...(tier.mode ? { mode: tier.mode } : {}) },
    store: false,
  };
}

const AGENT_KEYS = [...Object.keys(SDR_SPECIALISTS), 'ae'];

/* ------------------------------------------------------------------ SDK loading */

let sdkPromise = null;

/** Composes the SDK namespace (Responses API, trace export disabled). No API key is set globally: see runForUser. */
function buildSdk(agents, zodMod) {
  const sdk = { ...agents, zod: zodMod || agents.zod };
  if (typeof agents.setOpenAIAPI === 'function') agents.setOpenAIAPI('responses');
  if (typeof agents.setTracingDisabled === 'function') agents.setTracingDisabled(true);
  return sdk;
}

async function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = (async () => buildSdk(await import('@openai/agents'), await import('zod')))()
      .catch((err) => { sdkPromise = null; throw err; });
  }
  return sdkPromise;
}

/**
 * Runs an agent with ONE user's key: a fresh Runner whose model provider carries that key. Nothing global is
 * mutated, so concurrent requests from different users can never see each other's key.
 */
async function runForUser(sdk, agent, input, apiKey, runOptions) {
  if (typeof sdk.Runner === 'function' && typeof sdk.OpenAIProvider === 'function') {
    const provider = new sdk.OpenAIProvider({ apiKey, useResponses: true });
    const runner = new sdk.Runner({ modelProvider: provider, tracingDisabled: true });
    try {
      return await runner.run(agent, input, runOptions);
    } finally {
      if (typeof provider.close === 'function') await provider.close().catch(() => {});
    }
  }
  return sdk.run(agent, input, runOptions); // injected test SDKs without Runner/OpenAIProvider
}

/* ------------------------------------------------------------------ trace summary */

function summarizeTrace(result, state) {
  const handoffs = [];
  const agents = new Set();
  const remaining = [...state.toolCalls];
  const toolCalls = [];
  for (const item of result.newItems || []) {
    if (item.agent && item.agent.name) agents.add(item.agent.name);
    if (item.type === 'handoff_output_item') {
      handoffs.push({ from: item.sourceAgent && item.sourceAgent.name, to: item.targetAgent && item.targetAgent.name });
      if (item.targetAgent && item.targetAgent.name) agents.add(item.targetAgent.name);
    } else if (item.type === 'tool_call_item') {
      const name = item.rawItem && item.rawItem.name;
      const idx = remaining.findIndex((t) => t.tool === name);
      const outcome = idx >= 0 ? remaining.splice(idx, 1)[0] : { tool: name, ok: null };
      toolCalls.push({ agent: item.agent && item.agent.name, ...outcome });
    }
  }
  const usage = (result.rawResponses || []).reduce((acc, r) => {
    const u = (r && r.usage) || {};
    acc.inputTokens += u.inputTokens || 0;
    acc.outputTokens += u.outputTokens || 0;
    acc.totalTokens += u.totalTokens || 0;
    return acc;
  }, { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  return { turns: (result.rawResponses || []).length, agents: [...agents], handoffs, toolCalls, usage };
}

/* ------------------------------------------------------------------ handler */

exports.handler = withAuthQuota(async (event, user) => {
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return errorResponse(400, 'Invalid JSON body');

  // Demo requests: flagged demo output, no OpenAI call, no database access.
  if (isDemoRequest(body)) return demoResponse('agents-sdk-run', body);

  const input = sanitizeString(body.input, MAX_INPUT_CHARS);
  if (!input) return errorResponse(400, 'input is required');

  const { contactId, dealId } = body;
  if (contactId !== undefined && !isValidUUID(contactId)) return errorResponse(400, 'contactId must be a valid UUID');
  if (dealId !== undefined && !isValidUUID(dealId)) return errorResponse(400, 'dealId must be a valid UUID');
  if (body.agent !== undefined && body.agent !== 'triage' && !AGENT_KEYS.includes(body.agent)) {
    return errorResponse(400, `agent must be one of: triage, ${AGENT_KEYS.join(', ')}`);
  }
  if (body.tier !== undefined && !TIER_NAMES.includes(body.tier)) {
    return errorResponse(400, `tier must be one of: ${TIER_NAMES.join(', ')}`);
  }

  const maxTurns = clampMaxTurns(body.maxTurns);
  const prefs = extractPreferences(body);
  const tier = resolveTier(body.tier || 'thinking');
  const triageTier = resolveTier('default');

  try {
    // BYOK: the user's own OpenAI key (402 NO_API_KEY when none is saved).
    const apiKey = await resolveOpenAIKey({ userId: user.id });

    // Ownership checks up front so the model never sees another user's data.
    let contact = null;
    let deal = null;
    if (contactId) {
      const r = await loadOwnedContact(user.id, contactId);
      if (r.error) return errorResponse(r.error === 'Contact not found' ? 404 : 500, r.error);
      contact = r.row;
    }
    if (dealId) {
      const r = await loadOwnedDeal(user.id, dealId);
      if (r.error) return errorResponse(r.error === 'Deal not found' ? 404 : 500, r.error);
      deal = r.row;
    }

    const sdk = await loadSdk();
    const state = { drafts: [], toolCalls: [] };
    const tools = buildTools(sdk, { user, state, selectedContactId: contactId });
    const { triage, specialists, ae } = buildAgents(sdk, { tools, contact: contact && publicContact(contact), prefs, tier, triageTier });

    const startAgent = body.agent === 'ae' ? ae : specialists[body.agent] || triage;

    const context = [
      contact ? `Contact (id ${contact.id}): ${JSON.stringify(publicContact(contact))}` : 'No contact selected.',
      deal ? `Deal (id ${deal.id}): ${JSON.stringify(publicDeal(deal))}` : null,
    ].filter(Boolean).join('\n');

    const result = await runForUser(sdk, startAgent, `${context}\n\nRequest: ${input}`, apiKey, { maxTurns });

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        success: true,
        finalOutput: result.finalOutput ?? null,
        lastAgent: (result.lastAgent && result.lastAgent.name) || startAgent.name,
        drafts: state.drafts,
        trace: summarizeTrace(result, state),
        model: tier.model,
        tier: tier.name,
        maxTurns,
      }),
    };
  } catch (error) {
    const name = error && error.name;
    if (name === 'MaxTurnsExceededError') {
      return errorResponse(422, `The agent did not finish within ${maxTurns} turns. Try a more specific request.`);
    }
    return aiError('agents-sdk-run', error, { message: 'Agents SDK run failed. Please try again.' });
  }
});

// Test hooks only (the handler never uses these): inject a fake SDK and inspect pure helpers.
exports.__test = {
  proposeMeetingTimes,
  clampMaxTurns,
  SDR_SPECIALISTS,
  setSdk(agents, zodMod) { sdkPromise = agents ? Promise.resolve(buildSdk(agents, zodMod)) : null; },
};
