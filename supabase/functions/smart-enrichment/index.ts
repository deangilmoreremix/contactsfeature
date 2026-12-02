import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createStructured } from '../_shared/responses.ts'
import { HttpError, capArray, capString, consumeQuota, consumeQuotaUnlessDemo, handleError, jsonError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const requestId = newRequestId()
  try {
    const auth = await requireUser(req)
    const __body = await readJsonLimited(req, 1_000_000)
    await consumeQuotaUnlessDemo(auth, __body)
    const body = __body
    // Accept { data, enrichmentType, options } and the hook shape { contactId, contact, priority }.
    const hookShape = body.data === undefined && body.contact && typeof body.contact === 'object'
    const data = body.data ?? body.contact
    const enrichmentType: string | undefined = body.enrichmentType ?? (hookShape ? 'comprehensive' : undefined)
    const options = body.options ?? {}

    if (!data || typeof data !== 'object') {
      return jsonResponse({ error: 'data (or contact) is required' }, 400)
    }

    // DEMO path: legacy placeholder enrichment (fake values), only when explicitly requested.
    if (body.demo === true) {
      const demoResult = await performSmartEnrichment(data, enrichmentType ?? '', options)
      return jsonResponse({ ...demoResult, model: 'demo', demo: true }, 200)
    }

    const result = await performRealEnrichment(data, enrichmentType, body.contactId)
    return jsonResponse(result, 200)
  } catch (error) {
    return handleError(error, requestId, 'smart-enrichment', req)
  }
}))

async function performRealEnrichment(data: any, type: string | undefined, contactId?: string) {
  // Pure local normalization (no inference, no AI) for the basic type.
  if (!type || type === 'basic') {
    const base = await basicEnrichment(data, {})
    return { ...base, confidence: 0, model: null, note: 'Formatting only; no external enrichment performed' }
  }

  const focus = (['contact', 'company', 'social', 'interests'] as const).includes(type as any)
    ? (type as 'contact' | 'company' | 'social' | 'interests')
    : 'comprehensive'
  const { result, citations, model, log } = await enrichWithAI(data, focus)

  const enriched: any = { ...data }
  const enrichmentLog: string[] = []
  const wants = (section: string) => focus === 'comprehensive' || focus === section || (section === 'person' && focus === 'contact')

  if (wants('person') && (result.person.jobTitle || result.person.location || result.person.seniority)) {
    if (result.person.jobTitle && !enriched.jobTitle) enriched.jobTitle = result.person.jobTitle
    enriched.personData = result.person
    enrichmentLog.push('Person details found')
  }
  if (wants('company') && (result.company.name || result.company.website || result.company.industry)) {
    enriched.companyInfo = result.company
    enrichmentLog.push('Company details found')
  }
  if (wants('social') && Object.values(result.social).some(Boolean)) {
    enriched.socialProfiles = { ...(data.socialProfiles ?? {}), ...Object.fromEntries(Object.entries(result.social).filter(([, v]) => v)) }
    enrichmentLog.push('Social profile URLs found')
  }
  if (wants('interests') && result.interests.length > 0) {
    enriched.interests = result.interests
    enrichmentLog.push('Interests found')
  }
  if (focus !== 'interests' && (result.contactDetails.email || result.contactDetails.phone)) {
    enriched.publicContactDetails = result.contactDetails
    enrichmentLog.push('Published contact details found')
  }
  if (enrichmentLog.length === 0) enrichmentLog.push('No verifiable information found')
  enrichmentLog.push(...log)

  return {
    originalData: data,
    enrichedData: enriched,
    enrichmentLog,
    confidence: Math.round(result.confidence * 100),
    enrichedAt: new Date().toISOString(),
    contactId: contactId ?? data.id ?? null,
    citations,
    notes: result.notes,
    model,
  }
}

async function performSmartEnrichment(data: any, type: string, options: any = {}) {
  const enrichment = {
    originalData: data,
    enrichedData: { ...data },
    enrichmentLog: [],
    confidence: 0,
    enrichedAt: new Date().toISOString()
  }

  switch (type) {
    case 'contact':
      return await enrichContactData(data, options)
    case 'company':
      return await enrichCompanyData(data, options)
    case 'social':
      return await enrichSocialData(data, options)
    case 'comprehensive':
      return await comprehensiveEnrichment(data, options)
    default:
      return await basicEnrichment(data, options)
  }
}

async function enrichContactData(contact: any, options: any) {
  const enriched = { ...contact }
  const log = []

  // Email enrichment
  if (contact.email && options.enrichEmail) {
    const emailEnrichment = await enrichEmail(contact.email)
    enriched.emailData = emailEnrichment
    log.push('Email enriched')
  }

  // Phone enrichment
  if (contact.phone && options.enrichPhone) {
    const phoneEnrichment = await enrichPhone(contact.phone)
    enriched.phoneData = phoneEnrichment
    log.push('Phone enriched')
  }

  // Name enrichment
  if (contact.name && options.enrichName) {
    const nameEnrichment = await enrichName(contact.name)
    enriched.nameData = nameEnrichment
    log.push('Name enriched')
  }

  // Address enrichment
  if (contact.address && options.enrichAddress) {
    const addressEnrichment = await enrichAddress(contact.address)
    enriched.addressData = addressEnrichment
    log.push('Address enriched')
  }

  return {
    originalData: contact,
    enrichedData: enriched,
    enrichmentLog: log,
    confidence: calculateConfidence(log),
    enrichedAt: new Date().toISOString()
  }
}

async function enrichCompanyData(company: any, options: any) {
  const enriched = { ...company }
  const log = []

  // Company info enrichment
  if (company.name && options.enrichCompanyInfo) {
    const companyInfo = await enrichCompanyInfo(company.name)
    enriched.companyInfo = companyInfo
    log.push('Company info enriched')
  }

  // Industry classification
  if (options.classifyIndustry) {
    const industry = await classifyIndustry(company)
    enriched.industry = industry
    log.push('Industry classified')
  }

  // Company size estimation
  if (options.estimateSize) {
    const size = await estimateCompanySize(company)
    enriched.size = size
    log.push('Company size estimated')
  }

  return {
    originalData: company,
    enrichedData: enriched,
    enrichmentLog: log,
    confidence: calculateConfidence(log),
    enrichedAt: new Date().toISOString()
  }
}

async function enrichSocialData(contact: any, options: any) {
  const enriched = { ...contact }
  const log = []

  // Social media discovery
  if (options.findSocialProfiles) {
    const socialProfiles = await discoverSocialProfiles(contact)
    enriched.socialProfiles = socialProfiles
    log.push('Social profiles discovered')
  }

  // Social media metrics
  if (options.getSocialMetrics && enriched.socialProfiles) {
    const metrics = await getSocialMetrics(enriched.socialProfiles)
    enriched.socialMetrics = metrics
    log.push('Social metrics retrieved')
  }

  return {
    originalData: contact,
    enrichedData: enriched,
    enrichmentLog: log,
    confidence: calculateConfidence(log),
    enrichedAt: new Date().toISOString()
  }
}

async function comprehensiveEnrichment(data: any, options: any) {
  // Combine all enrichment types
  const result = await enrichContactData(data, options)
  if (data.company) {
    const companyResult = await enrichCompanyData(data.company, options)
    result.enrichedData.companyData = companyResult.enrichedData
    result.enrichmentLog.push(...companyResult.enrichmentLog)
  }

  const socialResult = await enrichSocialData(data, options)
  result.enrichedData.socialData = socialResult.enrichedData
  result.enrichmentLog.push(...socialResult.enrichmentLog)

  result.confidence = calculateConfidence(result.enrichmentLog)

  return result
}

async function basicEnrichment(data: any, options: any) {
  // Basic data cleaning and formatting
  const enriched = { ...data }
  const log = []

  // Data normalization
  if (data.name) {
    enriched.normalizedName = normalizeName(data.name)
    log.push('Name normalized')
  }

  if (data.email) {
    enriched.normalizedEmail = normalizeEmail(data.email)
    log.push('Email normalized')
  }

  if (data.phone) {
    enriched.normalizedPhone = normalizePhone(data.phone)
    log.push('Phone normalized')
  }

  return {
    originalData: data,
    enrichedData: enriched,
    enrichmentLog: log,
    confidence: calculateConfidence(log),
    enrichedAt: new Date().toISOString()
  }
}

// Helper functions
async function enrichEmail(email: string) {
  // Placeholder for email enrichment API
  return {
    domain: email.split('@')[1],
    isValid: true,
    isDisposable: false,
    provider: getEmailProvider(email)
  }
}

async function enrichPhone(phone: string) {
  // Placeholder for phone enrichment API
  return {
    country: 'US',
    type: 'mobile',
    carrier: 'Unknown'
  }
}

async function enrichName(name: string) {
  // Placeholder for name enrichment
  const parts = name.split(' ')
  return {
    firstName: parts[0],
    lastName: parts[parts.length - 1],
    middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : null
  }
}

async function enrichAddress(address: string) {
  // Placeholder for address enrichment
  return {
    formatted: address,
    components: {
      street: '',
      city: '',
      state: '',
      zip: ''
    }
  }
}

async function enrichCompanyInfo(name: string) {
  // Placeholder for company enrichment
  return {
    name: name,
    domain: `${name.toLowerCase()}.com`,
    industry: 'Unknown',
    size: 'Unknown'
  }
}

async function classifyIndustry(company: any) {
  // Placeholder for industry classification
  return 'Technology'
}

async function estimateCompanySize(company: any) {
  // Placeholder for company size estimation
  return '51-200'
}

async function discoverSocialProfiles(contact: any) {
  // Placeholder for social media discovery
  return {
    linkedin: null,
    twitter: null,
    facebook: null
  }
}

async function getSocialMetrics(profiles: any) {
  // Placeholder for social metrics
  return {
    followers: 0,
    posts: 0,
    engagement: 0
  }
}

function getEmailProvider(email: string): string {
  const domain = email.split('@')[1].toLowerCase()
  const providers = {
    'gmail.com': 'Gmail',
    'yahoo.com': 'Yahoo',
    'hotmail.com': 'Hotmail',
    'outlook.com': 'Outlook'
  }
  return providers[domain] || 'Other'
}

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

function normalizeEmail(email: string): string {
  return email.toLowerCase().trim()
}

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '')
}

function calculateConfidence(log: string[]): number {
  // Calculate confidence based on enrichment log
  const baseConfidence = 50
  const confidencePerItem = 10
  return Math.min(100, baseConfidence + (log.length * confidencePerItem))
}

// ---------------------------------------------------------------------------
// Real enrichment core: OpenAI Responses API + web_search + strict JSON schema.
// Never invents phone numbers, emails or URLs: anything not backed by a cited
// source (or already present in the input) is nulled out before returning.
// ---------------------------------------------------------------------------

interface EnrichmentResult {
  person: {
    fullName: string | null
    jobTitle: string | null
    seniority: string | null
    location: string | null
    summary: string | null
  }
  company: {
    name: string | null
    domain: string | null
    website: string | null
    industry: string | null
    sizeRange: string | null
    headquarters: string | null
    founded: string | null
    description: string | null
  }
  social: {
    linkedin: string | null
    twitter: string | null
    facebook: string | null
    instagram: string | null
  }
  contactDetails: {
    email: string | null
    phone: string | null
    sourceUrl: string | null
  }
  interests: string[]
  confidence: number
  notes: string[]
}

const nullableString = { type: ['string', 'null'] }

const ENRICHMENT_SCHEMA = {
  type: 'object',
  properties: {
    person: {
      type: 'object',
      properties: {
        fullName: nullableString,
        jobTitle: nullableString,
        seniority: nullableString,
        location: nullableString,
        summary: nullableString,
      },
      required: ['fullName', 'jobTitle', 'seniority', 'location', 'summary'],
    },
    company: {
      type: 'object',
      properties: {
        name: nullableString,
        domain: nullableString,
        website: nullableString,
        industry: nullableString,
        sizeRange: nullableString,
        headquarters: nullableString,
        founded: nullableString,
        description: nullableString,
      },
      required: ['name', 'domain', 'website', 'industry', 'sizeRange', 'headquarters', 'founded', 'description'],
    },
    social: {
      type: 'object',
      properties: {
        linkedin: nullableString,
        twitter: nullableString,
        facebook: nullableString,
        instagram: nullableString,
      },
      required: ['linkedin', 'twitter', 'facebook', 'instagram'],
    },
    contactDetails: {
      type: 'object',
      properties: { email: nullableString, phone: nullableString, sourceUrl: nullableString },
      required: ['email', 'phone', 'sourceUrl'],
    },
    interests: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'number' },
    notes: { type: 'array', items: { type: 'string' } },
  },
  required: ['person', 'company', 'social', 'contactDetails', 'interests', 'confidence', 'notes'],
}

const ENRICHMENT_INSTRUCTIONS = `You are a B2B contact and company research analyst. Use web search to find PUBLIC, professional information about the contact described, then return it in the required JSON schema.

Hard rules:
- Never invent or guess. Every value must come from a page you actually found, or from the input. If something is unknown or you are not sure it belongs to THIS person/company, return null (or an empty array).
- Never guess URLs from name patterns (no "linkedin.com/in/firstname-lastname" guesses). Social URLs must be profile URLs you saw in search results for this exact person. Company website/domain must be what you found, not name + ".com".
- Never fabricate phone numbers or email addresses. Only return an email or phone if it is published verbatim on a page you found, and put that page's URL in contactDetails.sourceUrl. Do not construct emails from naming patterns.
- If the name is common and the input lacks a company or email domain that disambiguates, prefer nulls over a guess.
- confidence is 0-1: how sure you are that the returned data describes the right person/company. Use a low value when little was found.
- interests must be professional interests evidenced by public sources, not speculation; otherwise return [].
- notes: briefly list what you could not verify or find.`

// -- URL / value validation -------------------------------------------------

function normUrl(u: string): string {
  try {
    const url = new URL(u.startsWith('http') ? u : `https://${u}`)
    return `${url.hostname.replace(/^www\./, '').toLowerCase()}${url.pathname.replace(/\/+$/, '').toLowerCase()}`
  } catch {
    return u.toLowerCase()
  }
}

function hostOf(u: string): string {
  try {
    return new URL(u.startsWith('http') ? u : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

const SOCIAL_HOSTS: Record<string, string[]> = {
  linkedin: ['linkedin.com'],
  twitter: ['twitter.com', 'x.com'],
  facebook: ['facebook.com', 'fb.com'],
  instagram: ['instagram.com'],
}

function hostMatches(host: string, allowed: string[]): boolean {
  return allowed.some((a) => host === a || host.endsWith(`.${a}`))
}

function validateEnrichment(
  raw: EnrichmentResult,
  citations: Array<{ url: string; title: string }>,
  input: any,
): { result: EnrichmentResult; log: string[] } {
  const log: string[] = []
  const cited = new Set(citations.map((c) => normUrl(c.url)))
  const inputText = JSON.stringify(input ?? {}).toLowerCase()
  const inInput = (u: string) => inputText.includes(normUrl(u))
  const backed = (u: string) => cited.has(normUrl(u)) || inInput(u)

  const out: EnrichmentResult = JSON.parse(JSON.stringify(raw))

  for (const platform of Object.keys(SOCIAL_HOSTS) as Array<keyof EnrichmentResult['social']>) {
    const url = out.social[platform]
    if (!url) continue
    if (!hostMatches(hostOf(url), SOCIAL_HOSTS[platform]) || !backed(url)) {
      out.social[platform] = null
      log.push(`Dropped unverified ${platform} URL`)
    }
  }

  if (out.company.website) {
    if (!backed(out.company.website)) {
      // A bare domain is acceptable only if some cited page lives on it.
      const host = hostOf(out.company.website)
      const hostCited = host && citations.some((c) => hostOf(c.url) === host)
      if (!hostCited) {
        out.company.website = null
        log.push('Dropped unverified company website')
      }
    }
  }
  if (out.company.domain) {
    const d = out.company.domain.toLowerCase().replace(/^www\./, '')
    const ok = citations.some((c) => hostOf(c.url) === d || hostOf(c.url).endsWith(`.${d}`)) || inputText.includes(d)
    if (!ok) {
      out.company.domain = null
      log.push('Dropped unverified company domain')
    }
  }

  const cd = out.contactDetails
  const sourceOk = !!cd.sourceUrl && cited.has(normUrl(cd.sourceUrl))
  if (cd.email) {
    const given = inputText.includes(cd.email.toLowerCase())
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cd.email) || (!given && !sourceOk)) {
      cd.email = null
      log.push('Dropped unverified email')
    }
  }
  if (cd.phone) {
    const digits = cd.phone.replace(/\D/g, '')
    const given = digits.length >= 7 && inputText.replace(/\D/g, '').includes(digits)
    if (digits.length < 7 || (!given && !sourceOk)) {
      cd.phone = null
      log.push('Dropped unverified phone number')
    }
  }
  if (!sourceOk && !cd.email && !cd.phone) cd.sourceUrl = null

  out.confidence = Math.max(0, Math.min(1, Number(out.confidence) || 0))
  return { result: out, log }
}

async function enrichWithAI(
  contact: any,
  focus: 'contact' | 'company' | 'social' | 'interests' | 'comprehensive',
): Promise<{ result: EnrichmentResult; citations: Array<{ url: string; title: string }>; model: string; log: string[] }> {
  const focusLine: Record<string, string> = {
    contact: 'Focus on the person: role, seniority, location, public profile links.',
    company: 'Focus on the company: website, industry, size, headquarters, founded year, description.',
    social: 'Focus on public social profile URLs for this exact person.',
    interests: 'Focus on professional interests evidenced by public sources.',
    comprehensive: 'Cover the person, their company, public social profiles and professional interests.',
  }
  const brief = JSON.stringify(contact ?? {}, (_k, v) => (typeof v === 'string' ? v.slice(0, 500) : v)).slice(0, 8000)

  const { data, citations, model } = await createStructured<EnrichmentResult>({
    tier: 'default',
    instructions: ENRICHMENT_INSTRUCTIONS,
    input: `${focusLine[focus]}\n\nContact data (may be partial):\n${brief}`,
    schema: ENRICHMENT_SCHEMA,
    schemaName: 'contact_enrichment',
    maxOutputTokens: 1500,
    webSearch: true,
  })

  const { result, log } = validateEnrichment(data, citations, contact)
  return { result, citations, model, log }
}
