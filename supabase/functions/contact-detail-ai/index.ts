import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createStructured } from "../_shared/responses.ts"
import { isUserKeyError } from "../_shared/userKeys.ts"
import { HttpError, capArray, capString, consumeQuota, consumeQuotaUnlessDemo, handleError, jsonError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const requestId = newRequestId()
  try {
    const auth = await requireUser(req)
    const supabaseClient = auth.userClient

    const __body = await readJsonLimited(req, 1_000_000)

    await consumeQuotaUnlessDemo(auth, __body)

    const body = __body

    // Accepts { contactData, detailType, context } or the contact object itself as the body
    // (edgeFunctionService.enhanceContactDetail sends the latter).
    const { demo, detailType, context, contactData: wrapped, ...rest } = body ?? {}
    const contactData = wrapped && typeof wrapped === 'object' ? wrapped : rest

    if (!contactData || typeof contactData !== 'object' || Object.keys(contactData).length === 0) {
      return jsonResponse({ error: 'Missing contact data in request body' }, 400)
    }

    // Demo contacts keep the original heuristic output; everything else uses the Responses API.
    if (demo === true) {
      const enhancedDetails = await enhanceContactDetails(contactData, detailType, context ?? {})
      return jsonResponse(enhancedDetails)
    }

    try {
      const enhancedDetails = await enhanceContactDetailsWithAi(contactData, detailType, context ?? {})
      return jsonResponse(enhancedDetails)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'contact-detail-ai', req)
  }
}))

async function enhanceContactDetails(contactData: any, detailType: string, context: any = {}) {
  const enhanced = {
    originalData: contactData,
    detailType: detailType || 'comprehensive',
    enhancedFields: {},
    aiInsights: {},
    recommendations: {},
    predictiveMetrics: {},
    lastEnhanced: new Date().toISOString()
  }

  switch (detailType) {
    case 'communication':
      enhanced.enhancedFields = await enhanceCommunicationDetails(contactData)
      enhanced.aiInsights = await generateCommunicationInsights(contactData)
      break
    case 'professional':
      enhanced.enhancedFields = await enhanceProfessionalDetails(contactData)
      enhanced.aiInsights = await generateProfessionalInsights(contactData)
      break
    case 'personal':
      enhanced.enhancedFields = await enhancePersonalDetails(contactData)
      enhanced.aiInsights = await generatePersonalInsights(contactData)
      break
    case 'engagement':
      enhanced.enhancedFields = await enhanceEngagementDetails(contactData)
      enhanced.aiInsights = await generateEngagementInsights(contactData)
      break
    default:
      enhanced.enhancedFields = await enhanceComprehensiveDetails(contactData)
      enhanced.aiInsights = await generateComprehensiveInsights(contactData)
  }

  enhanced.recommendations = await generateDetailRecommendations(contactData, detailType)
  enhanced.predictiveMetrics = await calculatePredictiveMetrics(contactData)

  return enhanced
}

async function enhanceCommunicationDetails(contact: any) {
  const enhanced = {}

  // Email enhancement
  if (contact.email) {
    enhanced.email = {
      original: contact.email,
      validated: await validateEmailAddress(contact.email),
      deliverability: await checkEmailDeliverability(contact.email),
      domain: extractEmailDomain(contact.email),
      provider: getEmailProvider(contact.email),
      riskScore: await calculateEmailRisk(contact.email)
    }
  }

  // Phone enhancement
  if (contact.phone) {
    enhanced.phone = {
      original: contact.phone,
      formatted: formatPhoneNumber(contact.phone),
      validated: await validatePhoneNumber(contact.phone),
      type: await detectPhoneType(contact.phone),
      carrier: await identifyCarrier(contact.phone),
      country: await detectPhoneCountry(contact.phone)
    }
  }

  // Address enhancement
  if (contact.address) {
    enhanced.address = {
      original: contact.address,
      standardized: await standardizeAddress(contact.address),
      validated: await validateAddress(contact.address),
      coordinates: await geocodeAddress(contact.address),
      timezone: await getTimezoneFromAddress(contact.address)
    }
  }

  // Social media enhancement
  if (contact.socialProfiles) {
    enhanced.social = {}
    for (const [platform, profile] of Object.entries(contact.socialProfiles)) {
      enhanced.social[platform] = {
        original: profile,
        verified: await verifySocialProfile(platform, profile),
        followers: await getFollowerCount(platform, profile),
        engagement: await calculateEngagementRate(platform, profile)
      }
    }
  }

  return enhanced
}

async function enhanceProfessionalDetails(contact: any) {
  const enhanced = {}

  // Job title enhancement
  if (contact.jobTitle) {
    enhanced.jobTitle = {
      original: contact.jobTitle,
      standardized: await standardizeJobTitle(contact.jobTitle),
      seniority: await determineSeniority(contact.jobTitle),
      function: await identifyJobFunction(contact.jobTitle),
      skills: await inferSkillsFromTitle(contact.jobTitle)
    }
  }

  // Company enhancement
  if (contact.company) {
    enhanced.company = {
      original: contact.company,
      standardized: await standardizeCompanyName(contact.company),
      domain: await findCompanyDomain(contact.company),
      industry: await classifyCompanyIndustry(contact.company),
      size: await estimateCompanySize(contact.company),
      revenue: await estimateCompanyRevenue(contact.company),
      founded: await getCompanyFoundedYear(contact.company)
    }
  }

  // Experience enhancement
  if (contact.experience) {
    enhanced.experience = {
      original: contact.experience,
      years: await calculateYearsOfExperience(contact.experience),
      trajectory: await analyzeCareerTrajectory(contact.experience),
      expertise: await identifyAreasOfExpertise(contact.experience)
    }
  }

  // Education enhancement
  if (contact.education) {
    enhanced.education = {
      original: contact.education,
      institutions: await standardizeInstitutions(contact.education),
      degrees: await classifyDegrees(contact.education),
      fields: await identifyFieldsOfStudy(contact.education)
    }
  }

  return enhanced
}

async function enhancePersonalDetails(contact: any) {
  const enhanced = {}

  // Name enhancement
  if (contact.name) {
    enhanced.name = {
      original: contact.name,
      formatted: formatName(contact.name),
      components: parseNameComponents(contact.name),
      cultural: await detectCulturalBackground(contact.name),
      gender: await predictGender(contact.name)
    }
  }

  // Demographics enhancement
  if (contact.location || contact.age || contact.income) {
    enhanced.demographics = {
      location: contact.location ? await enhanceLocation(contact.location) : null,
      age: contact.age ? await validateAge(contact.age) : null,
      income: contact.income ? await categorizeIncome(contact.income) : null,
      household: await estimateHouseholdSize(contact),
      interests: await inferPersonalInterests(contact)
    }
  }

  // Preferences enhancement
  if (contact.preferences) {
    enhanced.preferences = {
      original: contact.preferences,
      communication: await analyzeCommunicationPreferences(contact.preferences),
      content: await analyzeContentPreferences(contact.preferences),
      timing: await analyzeTimingPreferences(contact.preferences)
    }
  }

  return enhanced
}

async function enhanceEngagementDetails(contact: any) {
  const enhanced = {}

  // Interaction history enhancement
  if (contact.interactions) {
    enhanced.interactions = {
      original: contact.interactions,
      timeline: await buildInteractionTimeline(contact.interactions),
      patterns: await identifyInteractionPatterns(contact.interactions),
      sentiment: await analyzeInteractionSentiment(contact.interactions),
      effectiveness: await measureInteractionEffectiveness(contact.interactions)
    }
  }

  // Engagement metrics enhancement
  enhanced.metrics = {
    overallScore: contact.engagementScore || 0,
    emailEngagement: await calculateDetailedEmailEngagement(contact),
    socialEngagement: await calculateDetailedSocialEngagement(contact),
    websiteEngagement: await calculateDetailedWebsiteEngagement(contact),
    contentEngagement: await calculateContentEngagement(contact)
  }

  // Channel preferences
  enhanced.channels = {
    preferred: await identifyPreferredChannel(contact),
    performance: await analyzeChannelPerformance(contact),
    recommendations: await recommendOptimalChannels(contact)
  }

  return enhanced
}

async function enhanceComprehensiveDetails(contact: any) {
  const communication = await enhanceCommunicationDetails(contact)
  const professional = await enhanceProfessionalDetails(contact)
  const personal = await enhancePersonalDetails(contact)
  const engagement = await enhanceEngagementDetails(contact)

  return {
    communication,
    professional,
    personal,
    engagement
  }
}

async function generateCommunicationInsights(contact: any) {
  return {
    bestTime: await predictBestContactTime(contact),
    preferredChannel: await identifyPreferredChannel(contact),
    responseRate: await calculateResponseRate(contact),
    communicationStyle: await analyzeCommunicationStyle(contact)
  }
}

async function generateProfessionalInsights(contact: any) {
  return {
    influence: await calculateProfessionalInfluence(contact),
    decisionMaking: await assessDecisionMakingPower(contact),
    network: await analyzeProfessionalNetwork(contact),
    opportunities: await identifyProfessionalOpportunities(contact)
  }
}

async function generatePersonalInsights(contact: any) {
  return {
    interests: await inferPersonalInterests(contact),
    values: await identifyPersonalValues(contact),
    motivations: await understandMotivations(contact),
    personality: await predictPersonalityTraits(contact)
  }
}

async function generateEngagementInsights(contact: any) {
  return {
    engagementLevel: await classifyEngagementLevel(contact),
    churnRisk: await calculateChurnRisk(contact),
    growthPotential: await assessGrowthPotential(contact),
    advocacyPotential: await measureAdvocacyPotential(contact)
  }
}

async function generateComprehensiveInsights(contact: any) {
  return {
    communication: await generateCommunicationInsights(contact),
    professional: await generateProfessionalInsights(contact),
    personal: await generatePersonalInsights(contact),
    engagement: await generateEngagementInsights(contact)
  }
}

async function generateDetailRecommendations(contact: any, detailType: string) {
  const recommendations = []

  switch (detailType) {
    case 'communication':
      if (!contact.phone && !contact.email) {
        recommendations.push('Collect primary contact information')
      }
      if (contact.email && !(await validateEmailAddress(contact.email))) {
        recommendations.push('Verify and update email address')
      }
      break
    case 'professional':
      if (!contact.jobTitle) {
        recommendations.push('Gather current job title and responsibilities')
      }
      if (!contact.company) {
        recommendations.push('Identify company affiliation')
      }
      break
    case 'engagement':
      if (contact.engagementScore < 50) {
        recommendations.push('Implement re-engagement campaign')
      }
      break
  }

  return recommendations
}

async function calculatePredictiveMetrics(contact: any) {
  return {
    nextInteraction: await predictNextInteraction(contact),
    conversionProbability: await calculateConversionProbability(contact),
    lifetimeValue: await predictLifetimeValue(contact),
    churnProbability: await calculateChurnProbability(contact)
  }
}

// Helper functions (placeholders for actual implementations)
async function validateEmailAddress(email: string): Promise<boolean> {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  return emailRegex.test(email)
}

async function checkEmailDeliverability(email: string): Promise<string> {
  return 'deliverable'
}

function extractEmailDomain(email: string): string {
  return email.split('@')[1]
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

async function calculateEmailRisk(email: string): Promise<number> {
  return 10
}

function formatPhoneNumber(phone: string): string {
  const cleaned = phone.replace(/\D/g, '')
  if (cleaned.length === 10) {
    return `(${cleaned.slice(0, 3)}) ${cleaned.slice(3, 6)}-${cleaned.slice(6)}`
  }
  return phone
}

async function validatePhoneNumber(phone: string): Promise<boolean> {
  const phoneRegex = /^\+?[\d\s\-\(\)]{10,}$/
  return phoneRegex.test(phone)
}

async function detectPhoneType(phone: string): Promise<string> {
  return 'mobile'
}

async function identifyCarrier(phone: string): Promise<string> {
  return 'Unknown'
}

async function detectPhoneCountry(phone: string): Promise<string> {
  return 'US'
}

async function standardizeAddress(address: string): Promise<string> {
  return address
}

async function validateAddress(address: string): Promise<boolean> {
  return true
}

async function geocodeAddress(address: string): Promise<any> {
  return { lat: 0, lng: 0 }
}

async function getTimezoneFromAddress(address: string): Promise<string> {
  return 'UTC'
}

async function verifySocialProfile(platform: string, profile: any): Promise<boolean> {
  return true
}

async function getFollowerCount(platform: string, profile: any): Promise<number> {
  return 0
}

async function calculateEngagementRate(platform: string, profile: any): Promise<number> {
  return 0
}

async function standardizeJobTitle(title: string): Promise<string> {
  return title
}

async function determineSeniority(title: string): Promise<string> {
  return 'mid'
}

async function identifyJobFunction(title: string): Promise<string> {
  return 'other'
}

async function inferSkillsFromTitle(title: string): Promise<string[]> {
  return []
}

async function standardizeCompanyName(name: string): Promise<string> {
  return name
}

async function findCompanyDomain(name: string): Promise<string> {
  return `${name.toLowerCase()}.com`
}

async function classifyCompanyIndustry(name: string): Promise<string> {
  return 'Technology'
}

async function estimateCompanySize(name: string): Promise<string> {
  return '51-200'
}

async function estimateCompanyRevenue(name: string): Promise<string> {
  return '$10M-$50M'
}

async function getCompanyFoundedYear(name: string): Promise<number> {
  return 2000
}

async function calculateYearsOfExperience(experience: any): Promise<number> {
  return 5
}

async function analyzeCareerTrajectory(experience: any): Promise<string> {
  return 'steady'
}

async function identifyAreasOfExpertise(experience: any): Promise<string[]> {
  return []
}

async function standardizeInstitutions(education: any): Promise<string[]> {
  return []
}

async function classifyDegrees(education: any): Promise<string[]> {
  return []
}

async function identifyFieldsOfStudy(education: any): Promise<string[]> {
  return []
}

function formatName(name: string): string {
  return name.trim()
}

function parseNameComponents(name: string): any {
  const parts = name.split(' ')
  return {
    first: parts[0],
    last: parts[parts.length - 1],
    middle: parts.length > 2 ? parts.slice(1, -1) : []
  }
}

async function detectCulturalBackground(name: string): Promise<string> {
  return 'western'
}

async function predictGender(name: string): Promise<string> {
  return 'unknown'
}

async function enhanceLocation(location: string): Promise<any> {
  return { city: location, country: 'US' }
}

async function validateAge(age: number): Promise<boolean> {
  return age > 0 && age < 120
}

async function categorizeIncome(income: number): Promise<string> {
  if (income < 50000) return 'low'
  if (income < 100000) return 'medium'
  return 'high'
}

async function estimateHouseholdSize(contact: any): Promise<number> {
  return 2
}

async function inferPersonalInterests(contact: any): Promise<string[]> {
  return []
}

async function analyzeCommunicationPreferences(preferences: any): Promise<any> {
  return { frequency: 'weekly', channel: 'email' }
}

async function analyzeContentPreferences(preferences: any): Promise<any> {
  return { type: 'educational', topics: [] }
}

async function analyzeTimingPreferences(preferences: any): Promise<any> {
  return { bestDay: 'Tuesday', bestTime: '10:00' }
}

async function buildInteractionTimeline(interactions: any[]): Promise<any[]> {
  return interactions.map(i => ({ ...i, timestamp: new Date(i.date).getTime() }))
}

async function identifyInteractionPatterns(interactions: any[]): Promise<any> {
  return { frequency: 'weekly', preferredChannel: 'email' }
}

async function analyzeInteractionSentiment(interactions: any[]): Promise<string> {
  return 'positive'
}

async function measureInteractionEffectiveness(interactions: any[]): Promise<number> {
  return 75
}

async function calculateDetailedEmailEngagement(contact: any): Promise<any> {
  return { openRate: 0, clickRate: 0, responseRate: 0 }
}

async function calculateDetailedSocialEngagement(contact: any): Promise<any> {
  return { likes: 0, shares: 0, comments: 0 }
}

async function calculateDetailedWebsiteEngagement(contact: any): Promise<any> {
  return { pageViews: 0, timeOnSite: 0, bounceRate: 0 }
}

async function calculateContentEngagement(contact: any): Promise<any> {
  return { downloads: 0, shares: 0, saves: 0 }
}

async function identifyPreferredChannel(contact: any): Promise<string> {
  return contact.preferredChannel || 'email'
}

async function analyzeChannelPerformance(contact: any): Promise<any> {
  return { email: 80, phone: 60, social: 40 }
}

async function recommendOptimalChannels(contact: any): Promise<string[]> {
  return ['email', 'linkedin']
}

async function predictBestContactTime(contact: any): Promise<string> {
  return 'Tuesday 10:00 AM'
}

async function calculateResponseRate(contact: any): Promise<number> {
  return 75
}

async function analyzeCommunicationStyle(contact: any): Promise<string> {
  return 'professional'
}

async function calculateProfessionalInfluence(contact: any): Promise<number> {
  return 70
}

async function assessDecisionMakingPower(contact: any): Promise<string> {
  return 'medium'
}

async function analyzeProfessionalNetwork(contact: any): Promise<any> {
  return { connections: 500, influence: 75 }
}

async function identifyProfessionalOpportunities(contact: any): Promise<string[]> {
  return ['Networking events', 'Industry conferences']
}

async function identifyPersonalValues(contact: any): Promise<string[]> {
  return ['Innovation', 'Collaboration']
}

async function understandMotivations(contact: any): Promise<string[]> {
  return ['Career growth', 'Learning']
}

async function predictPersonalityTraits(contact: any): Promise<any> {
  return { openness: 80, conscientiousness: 75, extraversion: 70 }
}

async function classifyEngagementLevel(contact: any): Promise<string> {
  const score = contact.engagementScore || 0
  if (score > 80) return 'highly_engaged'
  if (score > 50) return 'moderately_engaged'
  return 'low_engagement'
}

async function calculateChurnRisk(contact: any): Promise<number> {
  let risk = 20
  if (contact.lastActivity) {
    const daysSince = (Date.now() - new Date(contact.lastActivity).getTime()) / (1000 * 60 * 60 * 24)
    if (daysSince > 90) risk += 50
    else if (daysSince > 30) risk += 25
  }
  return Math.min(100, risk)
}

async function assessGrowthPotential(contact: any): Promise<string> {
  return 'high'
}

async function measureAdvocacyPotential(contact: any): Promise<number> {
  return 80
}

async function predictNextInteraction(contact: any): Promise<string> {
  return '2024-01-15'
}

async function calculateConversionProbability(contact: any): Promise<number> {
  return 65
}

async function predictLifetimeValue(contact: any): Promise<number> {
  return 5000
}

async function calculateChurnProbability(contact: any): Promise<number> {
  return 25
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function aiFailure(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  console.error('[contact-detail-ai] AI call failed:', message)
  const status = /not configured/i.test(message) ? 500 : 502
  return jsonResponse({ error: 'AI request failed' }, status)
}

function compact(value: unknown, max = 24000): string {
  let text = ''
  try {
    text = JSON.stringify(value) ?? ''
  } catch {
    text = String(value)
  }
  return text.length > max ? text.slice(0, max) + '...[truncated]' : text
}

const todayIso = () => new Date().toISOString().slice(0, 10)

// ---------------------------------------------------------------------------
// Real AI path (OpenAI Responses API)
// ---------------------------------------------------------------------------

const LEVEL = ['low', 'medium', 'high', 'unknown']

const DETAIL_SCHEMA = {
  type: 'object',
  properties: {
    professional: {
      type: 'object',
      properties: {
        standardizedJobTitle: { type: ['string', 'null'] },
        seniority: { type: 'string', enum: ['entry', 'mid', 'senior', 'manager', 'director', 'executive', 'founder', 'unknown'] },
        jobFunction: { type: ['string', 'null'] },
        influence: { type: ['string', 'null'], description: 'Based only on title/role in the data.' },
        decisionMaking: { type: ['string', 'null'], description: 'Likely buying role if the title supports it; otherwise null.' },
        opportunities: { type: 'array', items: { type: 'string' } },
      },
      required: ['standardizedJobTitle', 'seniority', 'jobFunction', 'influence', 'decisionMaking', 'opportunities'],
    },
    communication: {
      type: 'object',
      properties: {
        bestTime: { type: ['string', 'null'], description: 'Only if the data (timezone, past response times) supports it; otherwise null.' },
        preferredChannel: { type: ['string', 'null'] },
        communicationStyle: { type: ['string', 'null'], description: 'Only if past messages in the data show it; otherwise null.' },
      },
      required: ['bestTime', 'preferredChannel', 'communicationStyle'],
    },
    personal: {
      type: 'object',
      properties: {
        interests: { type: 'array', items: { type: 'string' }, description: 'Interests explicitly stated in the data only.' },
        motivations: { type: 'array', items: { type: 'string' }, description: 'Motivations explicitly stated in the data only.' },
      },
      required: ['interests', 'motivations'],
    },
    engagement: {
      type: 'object',
      properties: {
        engagementLevel: { type: 'string', enum: LEVEL },
        churnRisk: { type: 'string', enum: LEVEL },
        growthPotential: { type: 'string', enum: LEVEL },
        advocacyPotential: { type: 'string', enum: LEVEL },
        patterns: { type: 'array', items: { type: 'string' } },
      },
      required: ['engagementLevel', 'churnRisk', 'growthPotential', 'advocacyPotential', 'patterns'],
    },
    recommendations: { type: 'array', items: { type: 'string' } },
    predictive: {
      type: 'object',
      properties: {
        nextInteractionSuggestion: { type: ['string', 'null'], description: 'When/how to reach out next, or null.' },
        conversionProbability: { type: ['integer', 'null'], description: '0-100, or null if the data cannot support an estimate.' },
        churnProbability: { type: ['integer', 'null'], description: '0-100, or null if the data cannot support an estimate.' },
        basis: { type: 'string', description: 'Which supplied facts the estimates rest on.' },
      },
      required: ['nextInteractionSuggestion', 'conversionProbability', 'churnProbability', 'basis'],
    },
    dataGaps: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'integer', description: '0-100. Lower when the contact record is sparse.' },
  },
  required: ['professional', 'communication', 'personal', 'engagement', 'recommendations', 'predictive', 'dataGaps', 'confidence'],
}

async function enhanceContactDetailsWithAi(contactData: any, detailType: string, context: any) {
  const type = detailType || 'comprehensive'

  const { data: ai, model, citations } = await createStructured<any>({
    tier: 'default',
    instructions: [
      'You enrich the detail view of a CRM contact for a solopreneur.',
      `Detail focus: ${type}. Still fill every field, using null / empty arrays / "unknown" when the data does not support an answer.`,
      'Use ONLY the contact data and context supplied. Never invent facts: no made-up revenue, company size, founding year, skills, education, follower counts, carriers or locations.',
      'Do NOT infer sensitive personal attributes (gender, ethnicity, cultural background, age, income, household, personality, health, religion).',
      'Probabilities are rough estimates: give them only when supplied activity/engagement data supports it, explain the basis, and lower confidence when data is thin.',
      `Today's date is ${todayIso()}.`,
    ].join('\n'),
    input: `Contact (JSON):\n${compact(contactData, 20000)}\n\nContext (JSON):\n${compact(context, 4000)}`,
    schema: DETAIL_SCHEMA,
    schemaName: 'contact_detail',
    maxOutputTokens: 2200,
  })

  // Deterministic fields derived straight from the record.
  const communicationFields: Record<string, any> = {}
  if (contactData.email) {
    const email = String(contactData.email)
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    communicationFields.email = {
      original: email,
      validated: valid,
      ...(valid ? { domain: extractEmailDomain(email), provider: getEmailProvider(email) } : {}),
    }
  }
  if (contactData.phone) {
    communicationFields.phone = { original: contactData.phone, formatted: formatPhoneNumber(String(contactData.phone)) }
  }
  if (contactData.address) communicationFields.address = { original: contactData.address }
  if (contactData.socialProfiles && typeof contactData.socialProfiles === 'object') {
    communicationFields.social = {}
    for (const [platform, profile] of Object.entries(contactData.socialProfiles)) {
      communicationFields.social[platform] = { original: profile }
    }
  }

  const professionalFields: Record<string, any> = {}
  if (contactData.jobTitle) {
    professionalFields.jobTitle = {
      original: contactData.jobTitle,
      standardized: ai.professional.standardizedJobTitle ?? contactData.jobTitle,
      seniority: ai.professional.seniority,
      function: ai.professional.jobFunction,
    }
  }
  if (contactData.company) professionalFields.company = { original: contactData.company }
  if (contactData.experience) professionalFields.experience = { original: contactData.experience }
  if (contactData.education) professionalFields.education = { original: contactData.education }

  const personalFields: Record<string, any> = {}
  if (contactData.name) {
    personalFields.name = { original: contactData.name, formatted: String(contactData.name).trim(), components: parseNameComponents(String(contactData.name)) }
  }
  if (contactData.location) personalFields.demographics = { location: { original: contactData.location } }
  if (contactData.preferences) personalFields.preferences = { original: contactData.preferences }

  const engagementFields: Record<string, any> = {
    metrics: {
      overallScore: contactData.engagementScore ?? null,
      emailEngagement: contactData.emailEngagement ?? null,
      socialEngagement: contactData.socialEngagement ?? null,
      websiteEngagement: contactData.websiteEngagement ?? null,
    },
    channels: { preferred: contactData.preferredChannel ?? ai.communication.preferredChannel },
  }
  if (contactData.interactions) engagementFields.interactions = { original: contactData.interactions }

  const fieldsBySection: Record<string, any> = {
    communication: communicationFields,
    professional: professionalFields,
    personal: personalFields,
    engagement: engagementFields,
  }
  const insightsBySection: Record<string, any> = {
    communication: ai.communication,
    professional: {
      influence: ai.professional.influence,
      decisionMaking: ai.professional.decisionMaking,
      opportunities: ai.professional.opportunities,
    },
    personal: ai.personal,
    engagement: ai.engagement,
  }

  const specific = ['communication', 'professional', 'personal', 'engagement'].includes(type)

  return {
    originalData: contactData,
    detailType: type,
    enhancedFields: specific ? fieldsBySection[type] : fieldsBySection,
    aiInsights: specific ? insightsBySection[type] : insightsBySection,
    recommendations: ai.recommendations,
    predictiveMetrics: {
      nextInteraction: ai.predictive.nextInteractionSuggestion,
      conversionProbability: ai.predictive.conversionProbability,
      lifetimeValue: contactData.lifetimeValue ?? null,
      churnProbability: ai.predictive.churnProbability,
      basis: ai.predictive.basis,
    },
    dataGaps: ai.dataGaps,
    confidence: ai.confidence,
    model,
    citations,
    lastEnhanced: new Date().toISOString(),
  }
}
