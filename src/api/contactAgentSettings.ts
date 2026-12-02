import type { OutboundPersonaId } from '../agents/personas';
import type { FollowupMode, ContactAgentSettings } from '../server/contactAgentSettings';
import { callNetlify } from '../utils/authedFetch';

// Netlify functions behind withAuth only accept POST, so get/save are selected with `action` in the body.
const FUNCTION_NAME = 'contact-agent-settings';

/** Returns the contact's settings, or null when none were saved yet. Throws the backend's real error otherwise. */
export async function fetchContactAgentSettings(contactId: string): Promise<ContactAgentSettings | null> {
  const res = await callNetlify<{ settings: ContactAgentSettings | null }>(FUNCTION_NAME, { action: 'get', contactId });
  return res.settings ?? null;
}

export async function saveContactAgentSettings(input: {
  contactId: string;
  personaId: OutboundPersonaId;
  followupMode: FollowupMode;
  isEnabled: boolean;
  notes?: string;
}): Promise<ContactAgentSettings> {
  const res = await callNetlify<{ settings: ContactAgentSettings }>(FUNCTION_NAME, { action: 'save', ...input });
  return res.settings;
}
