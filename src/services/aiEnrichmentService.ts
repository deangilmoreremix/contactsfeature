// AI Contact Enrichment Service
// Live web research through the OpenAI Responses API (web_search + strict JSON schema),
// proxied by netlify/functions/ai-respond.js. No mock data: every failure throws so the UI
// can tell the user, and unknown facts come back as null rather than being guessed.

import { logger } from './logger.service';
import { aiRespond } from './aiResponsesClient';

export interface ContactEnrichmentData {
  firstName?: string;
  lastName?: string;
  name?: string;
  email?: string;
  phone?: string;
  title?: string;
  company?: string;
  industry?: string;
  location?: {
    city?: string;
    state?: string;
    country?: string;
  };
  socialProfiles?: {
    linkedin?: string;
    twitter?: string;
    facebook?: string;
    website?: string;
  };
  avatar?: string;
  bio?: string;
  notes?: string;
  confidence?: number;
  enrichmentType?: 'real' | 'gpt5' | 'real_time';
  sources?: Array<{ url: string; title: string }>;
}

export interface EnrichmentInput {
  email?: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  title?: string;
  linkedinUrl?: string;
  socialProfiles?: Partial<Record<'linkedin' | 'twitter' | 'facebook' | 'instagram' | 'whatsapp' | 'website', string>>;
}

const nullableString = { type: ['string', 'null'] } as const;

const ENRICHMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'firstName', 'lastName', 'title', 'company', 'industry', 'phone', 'bio', 'notes',
    'city', 'state', 'country', 'linkedin', 'twitter', 'facebook', 'website', 'avatarUrl', 'confidence',
  ],
  properties: {
    firstName: nullableString,
    lastName: nullableString,
    title: nullableString,
    company: nullableString,
    industry: nullableString,
    phone: nullableString,
    bio: nullableString,
    notes: nullableString,
    city: nullableString,
    state: nullableString,
    country: nullableString,
    linkedin: nullableString,
    twitter: nullableString,
    facebook: nullableString,
    website: nullableString,
    avatarUrl: nullableString,
    confidence: { type: 'number' },
  },
} as const;

interface RawEnrichment {
  firstName: string | null; lastName: string | null; title: string | null; company: string | null;
  industry: string | null; phone: string | null; bio: string | null; notes: string | null;
  city: string | null; state: string | null; country: string | null;
  linkedin: string | null; twitter: string | null; facebook: string | null; website: string | null;
  avatarUrl: string | null; confidence: number;
}

const SYSTEM_PROMPT = `You are a B2B sales research assistant enriching a CRM contact record.
Use web search to find PUBLIC professional information about the person described.
Rules:
- Only report facts that appear in sources you found. If something is not found, return null. Never guess or invent emails, phone numbers, URLs or profile links.
- Social/profile URLs must be real URLs you saw in search results.
- If several people match, pick the one whose company/title/email domain best fits and lower the confidence.
- "confidence" is 0-100: how sure you are that the information is about the right person.
- "notes" is a short (max 3 sentences) summary of useful sales context (role, company focus, recent news).`;

const clean = <T extends string | null | undefined>(v: T): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

class AIEnrichmentService {
  /** Core: research one contact. Throws AIRequestError on failure. */
  async enrichContact(input: EnrichmentInput): Promise<ContactEnrichmentData> {
    const known = Object.entries({
      email: input.email,
      name: [input.firstName, input.lastName].filter(Boolean).join(' ') || undefined,
      company: input.company,
      title: input.title,
      linkedin: input.linkedinUrl ?? input.socialProfiles?.linkedin,
      twitter: input.socialProfiles?.twitter,
      facebook: input.socialProfiles?.facebook,
      instagram: input.socialProfiles?.instagram,
      website: input.socialProfiles?.website,
    })
      .filter(([, v]) => !!v)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n');

    if (!known) {
      throw new Error('Not enough information to research this contact. Add a name, email or company first.');
    }

    logger.info('Enriching contact via Responses API');

    const result = await aiRespond<RawEnrichment>({
      task: 'research',
      instructions: SYSTEM_PROMPT,
      input: `Research this contact and fill in the missing details.\nKnown information:\n${known}`,
      webSearch: { searchContextSize: 'medium' },
      jsonSchema: { name: 'contact_enrichment', schema: ENRICHMENT_SCHEMA as unknown as Record<string, unknown>, strict: true },
      maxOutputTokens: 8000,
    });

    const raw = result.json;
    if (!raw) throw new Error('The AI did not return enrichment data.');

    const location = {
      ...(clean(raw.city) ? { city: clean(raw.city)! } : {}),
      ...(clean(raw.state) ? { state: clean(raw.state)! } : {}),
      ...(clean(raw.country) ? { country: clean(raw.country)! } : {}),
    };
    const social = {
      ...(clean(raw.linkedin) ? { linkedin: clean(raw.linkedin)! } : {}),
      ...(clean(raw.twitter) ? { twitter: clean(raw.twitter)! } : {}),
      ...(clean(raw.facebook) ? { facebook: clean(raw.facebook)! } : {}),
      ...(clean(raw.website) ? { website: clean(raw.website)! } : {}),
    };

    const data: ContactEnrichmentData = {
      enrichmentType: 'real_time',
      confidence: Math.max(0, Math.min(100, Math.round(raw.confidence))),
      sources: result.citations.map((c) => ({ url: c.url, title: c.title })),
    };
    const assign = <K extends keyof ContactEnrichmentData>(key: K, value: ContactEnrichmentData[K] | undefined) => {
      if (value !== undefined) data[key] = value;
    };
    assign('firstName', clean(raw.firstName));
    assign('lastName', clean(raw.lastName));
    assign('email', clean(input.email));
    assign('title', clean(raw.title));
    assign('company', clean(raw.company));
    assign('industry', clean(raw.industry));
    assign('phone', clean(raw.phone));
    assign('bio', clean(raw.bio));
    assign('notes', clean(raw.notes));
    assign('avatar', clean(raw.avatarUrl));
    if (Object.keys(location).length) data.location = location;
    if (Object.keys(social).length) data.socialProfiles = social;
    return data;
  }

  async enrichContactByEmail(email: string, options: { firstName?: string; lastName?: string; company?: string } = {}) {
    return this.enrichContact({ email, ...options });
  }

  async enrichContactByName(firstName: string, lastName: string, company?: string) {
    return this.enrichContact({ firstName, lastName, ...(company ? { company } : {}) });
  }

  async enrichContactByLinkedIn(linkedinUrl: string) {
    return this.enrichContact({ linkedinUrl });
  }

  async enrichContactBySocialNetwork(platform: string, profileUrl: string) {
    return this.enrichContact({ socialProfiles: { [platform.toLowerCase()]: profileUrl } });
  }

  async enrichContactByMultipleSocialNetworks(socialProfiles: NonNullable<EnrichmentInput['socialProfiles']>) {
    return this.enrichContact({ socialProfiles });
  }

  /** Returns a profile photo URL found on the web, or '' when none was found. */
  async findContactImage(name: string, company?: string): Promise<string> {
    const [firstName = '', ...rest] = name.trim().split(/\s+/);
    const data = await this.enrichContact({
      firstName,
      lastName: rest.join(' '),
      ...(company ? { company } : {}),
    });
    return data.avatar ?? '';
  }

  /** Enrich several contacts. Individual failures are reported, not hidden. */
  async bulkEnrichContacts(
    contacts: Array<{ email?: string; name?: string; company?: string }>
  ): Promise<Array<ContactEnrichmentData | { error: string }>> {
    return Promise.all(
      contacts.map(async (c) => {
        try {
          const [firstName = '', ...rest] = (c.name ?? '').trim().split(/\s+/);
          return await this.enrichContact({
            ...(c.email ? { email: c.email } : {}),
            ...(firstName ? { firstName, lastName: rest.join(' ') } : {}),
            ...(c.company ? { company: c.company } : {}),
          });
        } catch (error) {
          return { error: error instanceof Error ? error.message : 'Enrichment failed' };
        }
      })
    );
  }
}

export const aiEnrichmentService = new AIEnrichmentService();
