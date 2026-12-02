import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

import { createStructured } from "../_shared/responses.ts";

// DEMO-path stubs: the legacy heuristic code below calls these. They intentionally
// do nothing, so the demo path never reaches an AI provider (and never fabricates AI output).
async function getAIResponse(_prompt: string): Promise<string | null> {
  return null
}
async function generateImageWithDalle(_prompt: string): Promise<string | null> {
  return null
}

const corsHeaders = {
  "Access-Control-Allow-Origin":
    Deno.env.get("FUNCTION_ALLOW_ORIGINS") ?? "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        global: {
          headers: { Authorization: req.headers.get('Authorization')! },
        },
      }
    )

    const requestBody = await req.json()
    const { type, contactData, enrichmentType, email, name, linkedin, contacts, enrichmentRequest, contactId } = requestBody

    let enrichedData

    // Use 'type' field first, fallback to 'enrichmentType' for backward compatibility
    const requestType = type || enrichmentType

    // Handle nested enrichmentRequest structure for backward compatibility
    let processedData = contactData || requestBody
    if (enrichmentRequest) {
      processedData = enrichmentRequest
      // Extract email from nested structure if present
      if (enrichmentRequest.email) {
        processedData.email = enrichmentRequest.email
      }
    }

    if (requestBody.demo === true) {
      // DEMO path: legacy heuristic enrichment (pattern-guessed placeholders), only on explicit request.
      enrichedData = await runDemoEnrichment(requestType, processedData, { email, name, linkedin, contacts })
      if (enrichedData && typeof enrichedData === 'object') enrichedData.demo = true
    } else {
      enrichedData = await runRealEnrichment(requestType, processedData, { email, name, linkedin, contacts, contactId })
    }

    return new Response(JSON.stringify(enrichedData), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })
  } catch (error) {
    console.error('AI Enrichment Error:', error)

    const msg = error instanceof Error ? error.message : 'An unexpected error occurred'
    const upstream = (msg.includes('OpenAI') && !msg.includes('API key not configured')) || error instanceof SyntaxError

    return new Response(JSON.stringify({
      error: msg,
      success: false,
    }), {
      status: upstream ? 502 : 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})

async function runDemoEnrichment(requestType: string | undefined, processedData: any, extra: any) {
  const { email, name, linkedin, contacts } = extra
  switch (requestType) {
    case 'image':
      return await findContactImage(processedData)
    case 'email':
      return await enrichByEmail(processedData.email || email, processedData)
    case 'name':
      return await enrichByName(processedData.name || name, processedData)
    case 'linkedin':
      return await enrichByLinkedIn(processedData.linkedin || linkedin, processedData)
    case 'bulk':
      return await enrichBulkContacts(contacts || processedData.contacts || processedData)
    case 'company':
      return await enrichCompanyInfo(processedData)
    case 'social':
      return await enrichSocialProfiles(processedData)
    case 'interests':
      return await enrichInterests(processedData)
    case 'comprehensive':
      return await comprehensiveEnrichment(processedData)
    default:
      return await basicEnrichment(processedData)
  }
}

// ---------------------------------------------------------------------------
// REAL path
// ---------------------------------------------------------------------------

async function runRealEnrichment(requestType: string | undefined, rawData: any, extra: any) {
  const { email, name, linkedin, contacts } = extra
  // Drop request-control keys so they are not sent to the model as if they were contact fields.
  const { demo: _demo, enrichmentType: _et, enrichmentRequest: _er, ...processedData } = rawData ?? {}
  switch (requestType) {
    case 'image':
      return await findContactImageReal(processedData)
    case 'email':
      return await realEnrich({ ...processedData, email: processedData.email || email }, 'email', 'company')
    case 'name':
      return await realEnrich({ ...processedData, name: processedData.name || name }, 'name', 'social')
    case 'linkedin':
      return await realEnrich({ ...processedData, linkedin: processedData.linkedin || linkedin }, 'linkedin', 'contact')
    case 'bulk':
      return await enrichBulkReal(contacts || processedData.contacts || processedData)
    case 'company':
      return await realEnrich(processedData, 'company', 'company')
    case 'social':
      return await realEnrich(processedData, 'social', 'social')
    case 'interests':
      return await realEnrich(processedData, 'interests', 'interests')
    case 'comprehensive':
      return await realEnrich(processedData, 'comprehensive', 'comprehensive')
    default: {
      // Basic = local formatting only. No AI claim, so confidence is 0.
      const basic = await basicEnrichment(processedData)
      return { success: true, data: { ...basic, confidence: 0, enrichmentNote: 'Formatting only; no external enrichment performed' } }
    }
  }
}

function lastSegment(url: string): string {
  try {
    const parts = new URL(url.startsWith('http') ? url : `https://${url}`).pathname.split('/').filter(Boolean)
    return parts[parts.length - 1] ?? ''
  } catch {
    return ''
  }
}

async function realEnrich(
  input: any,
  level: string,
  focus: 'contact' | 'company' | 'social' | 'interests' | 'comprehensive',
) {
  const enriched: any = await basicEnrichment(input)
  const { result, citations, model, log } = await enrichWithAI(input, focus)
  const confidencePct = Math.round(result.confidence * 100)
  const citedNorm = new Set(citations.map((c) => normUrl(c.url)))

  const wantsCompany = focus === 'company' || focus === 'comprehensive'
  const wantsSocial = focus === 'social' || focus === 'contact' || focus === 'comprehensive'
  const wantsInterests = focus === 'interests' || focus === 'comprehensive'

  if (wantsCompany) {
    const c = result.company
    enriched.companyInfo = {
      name: c.name,
      domain: c.domain ?? (c.website ? hostOf(c.website) : null),
      industry: c.industry,
      size: c.sizeRange,
      description: c.description,
      headquarters: c.headquarters,
      founded: c.founded,
      website: c.website,
    }
    if (c.industry && !enriched.industry) enriched.industry = c.industry
  }

  if (focus === 'contact' || focus === 'comprehensive') {
    if (result.person.jobTitle && !enriched.jobTitle) enriched.jobTitle = result.person.jobTitle
    enriched.personData = result.person
  }

  if (wantsSocial) {
    const profiles: any = {
      whatsapp: null,
      linkedin: null,
      email: input.email || null,
      twitter: null,
      facebook: null,
      instagram: null,
    }
    for (const platform of ['linkedin', 'twitter', 'facebook', 'instagram'] as const) {
      // A LinkedIn URL supplied by the user is kept as provided.
      const url = result.social[platform] ?? (platform === 'linkedin' && typeof input.linkedin === 'string' && input.linkedin ? input.linkedin : null)
      if (!url) continue
      profiles[platform] = {
        url,
        handle: lastSegment(url),
        verified: false,
        confidence: result.confidence,
        verificationStatus: citedNorm.has(normUrl(url)) ? 'found_in_cited_source' : 'provided_by_user',
        lastUpdated: new Date().toISOString(),
      }
    }
    enriched.socialProfiles = profiles
    enriched.socialDiscovery = {
      discoveredAt: new Date().toISOString(),
      confidence: result.confidence,
      sources: citations.map((c) => c.url),
    }
  }

  if (wantsInterests) enriched.interests = result.interests

  // Mirror a few fields at the top level of the payload for flat consumers (see contactService.enrichContactData).
  const flatSocial: Record<string, string> = {}
  for (const [k, v] of Object.entries(result.social)) if (v) flatSocial[k] = v as string

  if (result.contactDetails.email || result.contactDetails.phone) {
    enriched.publicContactDetails = result.contactDetails
  }

  enriched.enrichedAt = new Date().toISOString()
  enriched.enrichmentLevel = level
  enriched.confidence = confidencePct
  enriched.citations = citations
  enriched.enrichmentNotes = [...result.notes, ...log]
  enriched.aiModel = model

  return {
    success: true,
    data: enriched,
    // Added top-level mirrors (backward compatible):
    ...(result.contactDetails.phone ? { phone: result.contactDetails.phone } : {}),
    ...(result.company.industry ? { industry: result.company.industry } : {}),
    ...(Object.keys(flatSocial).length ? { socialProfiles: flatSocial } : {}),
    citations,
    model,
  }
}

async function enrichBulkReal(contacts: any) {
  if (!Array.isArray(contacts)) {
    return { success: false, error: 'Contacts must be an array' }
  }
  if (contacts.length > 50) {
    return { success: false, error: 'Bulk enrichment is limited to 50 contacts per request' }
  }

  const out: any[] = new Array(contacts.length)
  const errors: Array<{ index: number; error: string }> = []
  let next = 0
  const workers = Array.from({ length: Math.min(3, contacts.length) }, async () => {
    while (next < contacts.length) {
      const i = next++
      try {
        const r: any = await realEnrich(contacts[i], 'comprehensive', 'comprehensive')
        out[i] = r.data
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        errors.push({ index: i, error: message })
        out[i] = { ...contacts[i], enrichmentError: message }
      }
    }
  })
  await Promise.all(workers)

  if (contacts.length > 0 && errors.length === contacts.length) {
    // Every item failed: surface the upstream error (handled as 502 by the caller when it is an OpenAI error).
    throw new Error(errors[0].error)
  }

  return {
    success: true,
    data: out,
    processed: contacts.length - errors.length,
    failed: errors.length,
    errors,
    enrichedAt: new Date().toISOString(),
  }
}

async function findContactImageReal(data: any) {
  const contact = data.contact || data
  const { data: found, citations, model } = await createStructured<{
    imageUrl: string | null
    sourceUrl: string | null
    confidence: number
  }>({
    tier: 'fast',
    instructions: `Use web search to find a PUBLIC professional profile photo URL for the person described (for example from their company team page or a public profile). Return the direct image URL and the page it was found on. Never guess or construct URLs. If you cannot find a photo you are confident belongs to this exact person, return nulls. confidence is 0-1.`,
    input: `Person: ${JSON.stringify(contact).slice(0, 2000)}`,
    schema: {
      type: 'object',
      properties: {
        imageUrl: nullableString,
        sourceUrl: nullableString,
        confidence: { type: 'number' },
      },
      required: ['imageUrl', 'sourceUrl', 'confidence'],
    },
    schemaName: 'contact_image',
    maxOutputTokens: 400,
    webSearch: true,
  })

  let imageUrl: string | null = null
  let source: string | null = null
  if (found.imageUrl && /^https:\/\//i.test(found.imageUrl)) {
    // Verify the URL really serves an image; otherwise discard it.
    try {
      const head = await fetch(found.imageUrl, { method: 'GET', headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(5000) })
      if (head.ok && (head.headers.get('content-type') || '').startsWith('image/')) {
        imageUrl = found.imageUrl
        source = found.sourceUrl && citations.some((c) => normUrl(c.url) === normUrl(found.sourceUrl!)) ? found.sourceUrl : null
      }
    } catch {
      /* unreachable URL: discard */
    }
  }

  return {
    success: true,
    imageUrl,
    confidence: imageUrl ? Math.max(0, Math.min(1, found.confidence)) : 0,
    source,
    enrichedAt: new Date().toISOString(),
    contact,
    model,
  }
}

// Helper functions for enrichment
async function findContactImage(data: any) {
  const contact = data.contact || data
  const name = contact.name || contact.firstName + ' ' + contact.lastName || 'professional person'
  const company = contact.company || contact.organization || ''

  // Try to generate image with DALL-E
  const prompt = `Generate a professional headshot photo of ${name}${company ? ` working at ${company}` : ''}. Business attire, neutral background, professional appearance.`
  const aiImageUrl = await generateImageWithDalle(prompt)

  if (aiImageUrl) {
    return {
      success: true,
      imageUrl: aiImageUrl,
      confidence: 0.85,
      source: 'AI Generated (DALL-E)',
      enrichedAt: new Date().toISOString(),
      contact: contact
    }
  }

  // Fallback to mock images if AI fails
  const mockImages = [
    'https://images.pexels.com/photos/220453/pexels-photo-220453.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
    'https://images.pexels.com/photos/1239291/pexels-photo-1239291.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
    'https://images.pexels.com/photos/1222271/pexels-photo-1222271.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
    'https://images.pexels.com/photos/614810/pexels-photo-614810.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2'
  ]

  const randomImage = mockImages[Math.floor(Math.random() * mockImages.length)]

  return {
    success: true,
    imageUrl: randomImage,
    confidence: 0.75,
    source: 'Fallback (Mock Data)',
    enrichedAt: new Date().toISOString(),
    contact: contact
  }
}

async function enrichByEmail(email: string, data: any) {
  const enriched = await basicEnrichment({ email, ...data })

  if (email) {
    const domain = email.split('@')[1]
    enriched.emailDomain = domain
    enriched.emailProvider = getEmailProvider(email)

    // Try to get company info using AI
    const aiResponse = await getAIResponse(`Based on the email domain "${domain}", provide information about the company in JSON format: {"name": "Company Name", "industry": "Industry", "size": "Company Size (e.g., Small, Medium, Large, Enterprise)", "description": "Brief description"}. If you don't know the company, use generic information based on the domain type.`)

    if (aiResponse) {
      try {
        const companyData = JSON.parse(aiResponse)
        enriched.companyInfo = {
          domain: domain,
          name: companyData.name || 'Unknown',
          industry: companyData.industry || 'Unknown',
          size: companyData.size || 'Unknown',
          description: companyData.description || ''
        }
      } catch (parseError) {
        console.error('Failed to parse AI company response:', parseError)
        enriched.companyInfo = {
          domain: domain,
          industry: 'Unknown',
          size: 'Unknown'
        }
      }
    } else {
      enriched.companyInfo = {
        domain: domain,
        industry: 'Unknown',
        size: 'Unknown'
      }
    }
  }

  enriched.enrichmentLevel = 'email'
  return { success: true, data: enriched }
}

async function enrichByName(name: string, data: any) {
  const enriched = await basicEnrichment({ name, ...data })

  if (name) {
    enriched.nameParts = parseName(name)

    // Try to get social profiles using AI
    const aiResponse = await getAIResponse(`For the person named "${name}", suggest likely social media profiles in JSON format: {"linkedin": "https://linkedin.com/in/username", "twitter": "https://twitter.com/username", "facebook": "https://facebook.com/username"}. Use realistic usernames based on the name. If company info is available (${data.company || 'none'}), incorporate it into LinkedIn URL.`)

    if (aiResponse) {
      try {
        const socialData = JSON.parse(aiResponse)
        enriched.socialProfiles = {
          linkedin: socialData.linkedin || null,
          twitter: socialData.twitter || null,
          facebook: socialData.facebook || null
        }
      } catch (parseError) {
        console.error('Failed to parse AI social profiles response:', parseError)
        enriched.socialProfiles = {
          linkedin: null,
          twitter: null,
          facebook: null
        }
      }
    } else {
      enriched.socialProfiles = {
        linkedin: null,
        twitter: null,
        facebook: null
      }
    }
  }

  enriched.enrichmentLevel = 'name'
  return { success: true, data: enriched }
}

async function enrichByLinkedIn(linkedin: string, data: any) {
  const enriched = await basicEnrichment({ linkedin, ...data })

  enriched.socialProfiles = {
    linkedin: linkedin,
    twitter: null,
    facebook: null
  }

  enriched.enrichmentLevel = 'linkedin'
  return { success: true, data: enriched }
}

async function enrichBulkContacts(contacts: any[]) {
  if (!Array.isArray(contacts)) {
    return { success: false, error: 'Contacts must be an array' }
  }

  const enrichedContacts = await Promise.all(
    contacts.map(async (contact) => {
      return await basicEnrichment(contact)
    })
  )

  return {
    success: true,
    data: enrichedContacts,
    processed: enrichedContacts.length,
    enrichedAt: new Date().toISOString()
  }
}

async function basicEnrichment(data: any) {
  // Basic enrichment without AI
  const enriched = { ...data }

  if (data.email) {
    enriched.emailDomain = data.email.split('@')[1]
    enriched.emailProvider = getEmailProvider(data.email)
  }

  if (data.name) {
    enriched.nameParts = parseName(data.name)
  }

  if (data.phone) {
    enriched.phoneFormatted = formatPhoneNumber(data.phone)
  }

  enriched.enrichedAt = new Date().toISOString()
  enriched.enrichmentLevel = 'basic'
  enriched.confidence = 75

  return enriched
}

async function enrichCompanyInfo(data: any) {
  const enriched = await basicEnrichment(data)

  const companyName = data.company || data.organization || ''
  const domain = data.email ? data.email.split('@')[1] : ''

  if (companyName || domain) {
    // Try to get detailed company info using AI
    const prompt = `Provide detailed information about the company${companyName ? ` "${companyName}"` : ''}${domain ? ` with domain "${domain}"` : ''} in JSON format: {"name": "Full Company Name", "industry": "Primary Industry", "size": "Company Size (Startup/Small/Medium/Large/Enterprise)", "description": "Brief company description", "headquarters": "Location", "founded": "Founded year", "website": "Company website URL"}`

    const aiResponse = await getAIResponse(prompt)

    if (aiResponse) {
      try {
        const companyData = JSON.parse(aiResponse)
        enriched.companyInfo = {
          name: companyData.name || companyName || 'Unknown',
          domain: domain || companyData.website?.replace('https://', '').replace('http://', '').split('/')[0] || 'Unknown',
          industry: companyData.industry || 'Unknown',
          size: companyData.size || 'Unknown',
          description: companyData.description || '',
          headquarters: companyData.headquarters || 'Unknown',
          founded: companyData.founded || 'Unknown',
          website: companyData.website || `https://${domain}` || 'Unknown'
        }
      } catch (parseError) {
        console.error('Failed to parse AI company info response:', parseError)
        enriched.companyInfo = {
          domain: domain || 'Unknown',
          industry: 'Unknown',
          size: 'Unknown'
        }
      }
    } else {
      enriched.companyInfo = {
        domain: domain || 'Unknown',
        industry: 'Unknown',
        size: 'Unknown'
      }
    }
  }

  enriched.enrichmentLevel = 'company'
  return { success: true, data: enriched }
}

async function enrichSocialProfiles(data: any) {
  // Comprehensive social media profile discovery
  const enriched = await basicEnrichment(data)

  // Initialize social profiles structure
  enriched.socialProfiles = {
    whatsapp: null,
    linkedin: null,
    email: data.email || null,
    twitter: null,
    facebook: null,
    instagram: null
  }

  // Extract name for profile discovery
  const fullName = data.name || `${data.firstName || ''} ${data.lastName || ''}`.trim()
  const company = data.company || data.organization || ''

  // Discover social profiles based on available data
  if (fullName) {
    enriched.socialProfiles = await discoverSocialProfiles(fullName, company, data.email)
  }

  // Add confidence scores and verification status
  enriched.socialProfiles = await validateSocialProfiles(enriched.socialProfiles)

  enriched.enrichmentLevel = 'social'
  enriched.socialDiscovery = {
    discoveredAt: new Date().toISOString(),
    confidence: calculateSocialDiscoveryConfidence(enriched.socialProfiles),
    sources: ['AI-powered search', 'Pattern matching', 'Public data aggregation']
  }

  return { success: true, data: enriched }
}

async function enrichInterests(data: any) {
  const enriched = await basicEnrichment(data)

  const name = data.name || ''
  const company = data.company || data.organization || ''
  const jobTitle = data.jobTitle || data.position || ''
  const industry = data.industry || ''

  // Try to generate interests using AI
  const prompt = `Based on this person's information - Name: ${name}, Company: ${company}, Job Title: ${jobTitle}, Industry: ${industry} - suggest 5-8 professional interests or hobbies they might have. Return as JSON array of strings.`

  const aiResponse = await getAIResponse(prompt)

  if (aiResponse) {
    try {
      const interests = JSON.parse(aiResponse)
      enriched.interests = Array.isArray(interests) ? interests : []
    } catch (parseError) {
      console.error('Failed to parse AI interests response:', parseError)
      enriched.interests = []
    }
  } else {
    enriched.interests = []
  }

  enriched.enrichmentLevel = 'interests'
  return { success: true, data: enriched }
}

async function comprehensiveEnrichment(data: any) {
  // Combine all enrichment types
  let enriched = await basicEnrichment(data)
  const companyResult = await enrichCompanyInfo(enriched)
  const socialResult = await enrichSocialProfiles(enriched)
  const interestsResult = await enrichInterests(enriched)

  enriched = {
    ...enriched,
    ...companyResult.data,
    ...socialResult.data,
    ...interestsResult.data
  }

  enriched.enrichmentLevel = 'comprehensive'
  return { success: true, data: enriched }
}

function getEmailProvider(email: string): string {
  const domain = (email.split('@')[1] ?? '').toLowerCase()

  const providers = {
    'gmail.com': 'Gmail',
    'yahoo.com': 'Yahoo',
    'hotmail.com': 'Hotmail',
    'outlook.com': 'Outlook',
    'icloud.com': 'iCloud'
  }

  return providers[domain] || 'Other'
}

function parseName(name: string) {
  const parts = name.trim().split(' ')
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
    middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : null
  }
}

function formatPhoneNumber(phone: string): string {
  // Basic formatting - would use a proper library in production
  const cleaned = phone.replace(/\D/g, '')
  if (cleaned.length === 10) {
    return `(${cleaned.slice(0, 3)}) ${cleaned.slice(3, 6)}-${cleaned.slice(6)}`
  }
  return phone
}

// Social Profile Discovery Functions
async function discoverSocialProfiles(fullName: string, company: string, email?: string): Promise<any> {
  const profiles = {
    whatsapp: null,
    linkedin: null,
    email: email || null,
    twitter: null,
    facebook: null,
    instagram: null
  }

  if (!fullName || fullName.trim().length < 2) {
    return profiles
  }

  // Generate potential social media handles
  const nameParts = fullName.toLowerCase().split(' ')
  const firstName = nameParts[0]
  const lastName = nameParts[nameParts.length - 1]
  const companySlug = company ? company.toLowerCase().replace(/[^a-z0-9]/g, '') : ''

  // LinkedIn profile discovery
  profiles.linkedin = await discoverLinkedInProfile(fullName, company)

  // Twitter/X profile discovery
  profiles.twitter = await discoverTwitterProfile(firstName, lastName, company)

  // Facebook profile discovery
  profiles.facebook = await discoverFacebookProfile(fullName, company)

  // Instagram profile discovery
  profiles.instagram = await discoverInstagramProfile(firstName, lastName, company)

  // WhatsApp (based on phone if available - would need phone data)
  profiles.whatsapp = null // Would require phone number data

  return profiles
}

async function discoverLinkedInProfile(fullName: string, company: string): Promise<any> {
  // In production, this would use LinkedIn API or web scraping
  // For now, return a structured placeholder
  const nameSlug = fullName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
  const companySlug = company ? company.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') : ''

  return {
    url: `https://linkedin.com/in/${nameSlug}`,
    handle: nameSlug,
    verified: false,
    confidence: 0.6,
    company: companySlug,
    lastUpdated: new Date().toISOString()
  }
}

async function discoverTwitterProfile(firstName: string, lastName: string, company: string): Promise<any> {
  // Generate potential Twitter handles
  const handle1 = `${firstName}${lastName}`
  const handle2 = `${firstName}_${lastName}`
  const handle3 = `${firstName[0]}${lastName}`

  // In production, would check which handle exists
  return {
    url: `https://twitter.com/${handle1}`,
    handle: handle1,
    username: handle1,
    verified: false,
    confidence: 0.5,
    followers: null,
    lastUpdated: new Date().toISOString()
  }
}

async function discoverFacebookProfile(fullName: string, company: string): Promise<any> {
  const nameSlug = fullName.toLowerCase().replace(/\s+/g, '.').replace(/[^a-z0-9.]/g, '')

  return {
    url: `https://facebook.com/${nameSlug}`,
    handle: nameSlug,
    verified: false,
    confidence: 0.4,
    lastUpdated: new Date().toISOString()
  }
}

async function discoverInstagramProfile(firstName: string, lastName: string, company: string): Promise<any> {
  const handle1 = `${firstName}${lastName}`
  const handle2 = `${firstName}_${lastName}`
  const handle3 = `${firstName}.${lastName}`

  return {
    url: `https://instagram.com/${handle1}`,
    handle: handle1,
    username: handle1,
    verified: false,
    confidence: 0.5,
    followers: null,
    lastUpdated: new Date().toISOString()
  }
}

async function validateSocialProfiles(profiles: any): Promise<any> {
  // Add validation status and confidence scores
  const validatedProfiles = { ...profiles }

  // Validate email format if present
  if (validatedProfiles.email) {
    validatedProfiles.emailValidation = {
      isValid: isValidEmail(validatedProfiles.email),
      confidence: 0.9,
      provider: getEmailProvider(validatedProfiles.email)
    }
  }

  // Add verification status for each social profile
  Object.keys(validatedProfiles).forEach(platform => {
    if (validatedProfiles[platform] && typeof validatedProfiles[platform] === 'object') {
      validatedProfiles[platform] = {
        ...validatedProfiles[platform],
        verificationStatus: 'unverified', // In production, would check if profile exists
        lastChecked: new Date().toISOString(),
        isActive: true // Placeholder
      }
    }
  })

  return validatedProfiles
}

function calculateSocialDiscoveryConfidence(profiles: any): number {
  let totalConfidence = 0
  let profileCount = 0

  Object.values(profiles).forEach((profile: any) => {
    if (profile && typeof profile === 'object' && profile.confidence) {
      totalConfidence += profile.confidence
      profileCount++
    }
  })

  return profileCount > 0 ? totalConfidence / profileCount : 0
}

function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  return emailRegex.test(email)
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
