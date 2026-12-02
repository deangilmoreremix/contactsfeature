/**
 * Built-in agent catalog shared by get-agents / save-agent-settings.
 * The ids MUST match BUILTIN_AGENTS in supabase/functions/agent-runner/index.ts
 * (src/tests/backend-agents-settings-agents.test.ts asserts they stay in sync).
 */
const BUILTIN_AGENTS = [
  { id: 'ai-sdr-agent', name: 'AI SDR', description: 'Plans outreach and next steps for a contact.' },
  { id: 'ai-dialer-agent', name: 'AI Dialer', description: 'Prepares a call plan, talk track and objection answers for a contact.' },
  { id: 'signals-agent', name: 'Signals', description: 'Reads the CRM record for buying signals and risks.' },
  { id: 'lead-db-agent', name: 'Lead DB', description: 'Assesses lead data quality and suggests enrichment steps.' },
  { id: 'meetings-agent', name: 'Meetings', description: 'Proposes meeting goals, an agenda and scheduling follow-ups.' },
  { id: 'ai-journeys-agent', name: 'AI Journeys', description: 'Maps the contact or deal journey and suggests next stages.' },
  { id: 'ai-ae-agent', name: 'AI AE', description: 'Account-executive guidance for a deal: strategy, risks, next steps.' },
  { id: 'crm-ops-agent', name: 'CRM Ops', description: 'Finds CRM hygiene issues and proposes clean-up tasks.' },
  { id: 'agent-builder', name: 'Agent Builder', description: 'Drafts an agent specification from a plain-language goal.' },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseJsonBody(event) {
  try {
    const parsed = JSON.parse(event.body || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

module.exports = { BUILTIN_AGENTS, UUID_RE, parseJsonBody };
