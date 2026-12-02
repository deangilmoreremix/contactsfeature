import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createStructured } from '../_shared/responses.ts'
import { isDemoRequest } from '../_shared/demo.ts'
import { HttpError, capArray, capString, consumeQuota, consumeQuotaUnlessDemo, handleError, jsonError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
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
    // Accept both caller shapes: { contactData, scoringCriteria } and { contactId, contact, urgency }
    const contactData = body.contactData ?? body.contact
    const scoringCriteria = body.scoringCriteria ?? {}
    const demo = isDemoRequest(body)

    if (!contactData || typeof contactData !== 'object') {
      return jsonResponse({ error: 'contactData (or contact) is required' }, 400)
    }

    // DEMO path: deterministic heuristic, no API call.
    if (demo) {
      const score = await calculateSmartScore(contactData, scoringCriteria)
      return jsonResponse({ ...score, model: 'demo', confidence: 0.3, demo: true }, 200)
    }

    const score = await calculateAiScore(contactData, scoringCriteria, body.urgency)
    return jsonResponse(score, 200)
  } catch (error) {
    return handleError(error, requestId, 'smart-score', req)
  }
}))

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

async function calculateAiScore(data: any, criteria: any, urgency?: string) {
  const instructions = `You are a CRM lead-scoring analyst. Score ONE contact from 0-100 for sales priority and data quality, using ONLY the contact data supplied (and any custom criteria). Never invent facts about the contact.
- Return 3-7 factors, each with a snake_case name, a 0-100 score, a weight (weights sum to 1.0) and a one-sentence rationale citing the specific field(s) used.
- Missing data must lower your confidence and be listed in missingData; do not guess it.
- totalScore must equal the weight-averaged factor scores (rounded).
- confidence is 0-1: how well the supplied data supports the score (sparse records get low confidence).`

  const input = `Contact data:\n${JSON.stringify(data).slice(0, 12000)}\n\nCustom scoring criteria:\n${JSON.stringify(criteria ?? {})}${urgency ? `\nUrgency: ${urgency}` : ''}`

  const { data: out, model } = await createStructured<{
    totalScore: number
    factors: Array<{ factor: string; score: number; weight: number; rationale: string }>
    confidence: number
    summary: string
    missingData: string[]
  }>({
    tier: 'default',
    instructions,
    input,
    schemaName: 'smart_score',
    maxOutputTokens: 1200,
    schema: {
      type: 'object',
      properties: {
        totalScore: { type: 'integer' },
        factors: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              factor: { type: 'string' },
              score: { type: 'integer' },
              weight: { type: 'number' },
              rationale: { type: 'string' },
            },
            required: ['factor', 'score', 'weight', 'rationale'],
          },
        },
        confidence: { type: 'number' },
        summary: { type: 'string' },
        missingData: { type: 'array', items: { type: 'string' } },
      },
      required: ['totalScore', 'factors', 'confidence', 'summary', 'missingData'],
    },
  })

  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
  const factors = out.factors.map((f) => ({ ...f, score: clamp(Math.round(f.score), 0, 100) }))
  const totalScore = clamp(Math.round(out.totalScore), 0, 100)

  return {
    totalScore,
    factors,
    grade: getGrade(totalScore),
    calculatedAt: new Date().toISOString(),
    confidence: clamp(out.confidence, 0, 1),
    summary: out.summary,
    missingData: out.missingData,
    model,
  }
}

async function calculateSmartScore(data: any, criteria: any = {}) {
  let score = 0
  const maxScore = 100
  const factors = []

  // Email quality (20 points)
  if (data.email) {
    const emailScore = calculateEmailScore(data.email)
    score += emailScore * 0.2
    factors.push({ factor: 'email_quality', score: emailScore, weight: 0.2 })
  }

  // Phone completeness (15 points)
  if (data.phone) {
    const phoneScore = data.phone.length > 8 ? 100 : 50
    score += phoneScore * 0.15
    factors.push({ factor: 'phone_completeness', score: phoneScore, weight: 0.15 })
  }

  // Company info (25 points)
  if (data.company || data.jobTitle) {
    let companyScore = 0
    if (data.company) companyScore += 50
    if (data.jobTitle) companyScore += 50
    score += companyScore * 0.25
    factors.push({ factor: 'company_info', score: companyScore, weight: 0.25 })
  }

  // Social profiles (20 points)
  if (data.socialProfiles) {
    const socialCount = Object.values(data.socialProfiles).filter(Boolean).length
    const socialScore = Math.min(socialCount * 25, 100)
    score += socialScore * 0.2
    factors.push({ factor: 'social_profiles', score: socialScore, weight: 0.2 })
  }

  // Engagement history (20 points)
  if (data.engagementHistory) {
    const engagementScore = Math.min(data.engagementHistory.length * 10, 100)
    score += engagementScore * 0.2
    factors.push({ factor: 'engagement_history', score: engagementScore, weight: 0.2 })
  }

  // Apply custom criteria
  if (criteria.priorityContacts && data.isPriority) {
    score += 10
    factors.push({ factor: 'priority_bonus', score: 100, weight: 0.1 })
  }

  if (criteria.recentActivity && data.lastActivity) {
    const daysSinceActivity = (Date.now() - new Date(data.lastActivity).getTime()) / (1000 * 60 * 60 * 24)
    if (daysSinceActivity < 30) {
      score += 5
      factors.push({ factor: 'recent_activity', score: 100, weight: 0.05 })
    }
  }

  return {
    totalScore: Math.min(Math.round(score), maxScore),
    factors,
    grade: getGrade(Math.round(score)),
    calculatedAt: new Date().toISOString()
  }
}

function calculateEmailScore(email: string): number {
  let score = 50 // Base score

  // Check for professional domains
  const professionalDomains = ['.com', '.org', '.net', '.edu', '.gov']
  const domain = email.split('@')[1]
  if (professionalDomains.some(pd => domain.includes(pd))) {
    score += 30
  }

  // Check for disposable email domains
  const disposableDomains = ['10minutemail.com', 'guerrillamail.com', 'mailinator.com']
  if (disposableDomains.some(dd => domain.includes(dd))) {
    score -= 40
  }

  // Length and format
  if (email.length > 10) score += 10
  if (/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) score += 10

  return Math.max(0, Math.min(100, score))
}

function getGrade(score: number): string {
  if (score >= 90) return 'A'
  if (score >= 80) return 'B'
  if (score >= 70) return 'C'
  if (score >= 60) return 'D'
  return 'F'
}