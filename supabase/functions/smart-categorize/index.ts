import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createStructured } from '../_shared/responses.ts'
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
    const __body = await readJsonLimited(req, 300_000)
    await consumeQuotaUnlessDemo(auth, __body)
    const body = __body
    // Accept batch { contacts, criteria } and single { contactId, contact } shapes.
    const single = !Array.isArray(body.contacts) && body.contact && typeof body.contact === 'object'
    const contacts: any[] = Array.isArray(body.contacts) ? body.contacts : single ? [body.contact] : []
    if (contacts.length > MAX_ITEMS) throw new HttpError(400, `At most ${MAX_ITEMS} contacts are allowed per request`)
    const criteria = body.criteria ?? {}

    if (contacts.length === 0) {
      return jsonResponse({ error: 'contacts (array) or contact is required' }, 400)
    }

    // DEMO path: heuristic scoring, no API call.
    const result = body.demo === true
      ? { ...(await categorizeContacts(contacts, criteria)), model: 'demo', demo: true }
      : await categorizeContactsWithAI(contacts, criteria)

    if (single) {
      const flat = Object.values((result as any).categories).flat()[0] as any
      return jsonResponse({
        ...result,
        contactId: body.contactId ?? body.contact?.id ?? null,
        category: flat?.category ?? null,
        tags: flat?.tags ?? [],
        confidence: flat?.confidence ?? null,
        reasoning: flat?.reasoning ?? null,
      }, 200)
    }
    return jsonResponse(result, 200)
  } catch (error) {
    return handleError(error, requestId, 'smart-categorize', req)
  }
}))

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

const CHUNK_SIZE = 25
const MAX_ITEMS = 25

async function categorizeContactsWithAI(contacts: any[], criteria: any) {
  const categories: Record<string, any[]> = { hot: [], warm: [], cold: [], unqualified: [] }
  const failed: any[] = []
  let modelUsed = ''

  const instructions = `You are a CRM lead-categorization analyst. Assign each contact to exactly one category using ONLY the data supplied for that contact and the custom criteria:
- hot: strong buying signals or fit and recent engagement
- warm: good fit or some engagement, needs nurturing
- cold: little engagement or weak fit, but plausible
- unqualified: poor fit, invalid or insufficient data to justify outreach
Rules: never invent facts; sparse records should get low confidence (and usually cold/unqualified rather than a guess at hot). confidence is 0-1. reasoning is one sentence citing the fields used. tags are 0-4 short lowercase labels grounded in the data. Return one result per input index.`

  for (let start = 0; start < contacts.length; start += CHUNK_SIZE) {
    const chunk = contacts.slice(start, start + CHUNK_SIZE)
    const input = `Custom criteria: ${JSON.stringify(criteria ?? {})}\n\nContacts (index = position):\n` +
      JSON.stringify(chunk.map((c, i) => ({ index: i, ...c })), (_k, v) => typeof v === 'string' ? v.slice(0, 500) : v)

    const { data, model } = await createStructured<{
      results: Array<{ index: number; category: string; confidence: number; reasoning: string; tags: string[] }>
    }>({
      tier: 'default',
      instructions,
      input,
      schemaName: 'smart_categorize',
      maxOutputTokens: 400 + chunk.length * 120,
      schema: {
        type: 'object',
        properties: {
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                category: { type: 'string', enum: ['hot', 'warm', 'cold', 'unqualified'] },
                confidence: { type: 'number' },
                reasoning: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
              },
              required: ['index', 'category', 'confidence', 'reasoning', 'tags'],
            },
          },
        },
        required: ['results'],
      },
    })
    modelUsed = model

    const byIndex = new Map(data.results.map((r) => [r.index, r]))
    chunk.forEach((contact, i) => {
      const r = byIndex.get(i)
      if (!r || !categories[r.category]) {
        failed.push({ contact, error: 'Model returned no category for this contact' })
        return
      }
      categories[r.category].push({
        ...contact,
        category: r.category,
        confidence: Math.max(0, Math.min(1, r.confidence)),
        reasoning: r.reasoning,
        tags: r.tags,
        categorizedAt: new Date().toISOString(),
      })
    })
  }

  return {
    categories,
    summary: {
      total: contacts.length,
      hot: categories.hot.length,
      warm: categories.warm.length,
      cold: categories.cold.length,
      unqualified: categories.unqualified.length,
      failed: failed.length,
    },
    failed,
    model: modelUsed,
  }
}

async function categorizeContacts(contacts: any[], criteria: any = {}) {
  const categories: any = {
    hot: [],
    warm: [],
    cold: [],
    unqualified: []
  }

  for (const contact of contacts) {
    const category = await determineCategory(contact, criteria)
    categories[category].push({
      ...contact,
      category,
      categorizedAt: new Date().toISOString()
    })
  }

  return {
    categories,
    summary: {
      total: contacts.length,
      hot: categories.hot.length,
      warm: categories.warm.length,
      cold: categories.cold.length,
      unqualified: categories.unqualified.length
    }
  }
}

async function determineCategory(contact: any, criteria: any) {
  let score = 0

  // Engagement score
  if (contact.engagementScore) {
    score += contact.engagementScore * 0.3
  }

  // Company size
  if (contact.companySize) {
    if (contact.companySize > 1000) score += 20
    else if (contact.companySize > 100) score += 15
    else if (contact.companySize > 10) score += 10
  }

  // Job title
  if (contact.jobTitle) {
    const executiveTitles = ['ceo', 'cto', 'cfo', 'vp', 'director', 'manager']
    if (executiveTitles.some(title => contact.jobTitle.toLowerCase().includes(title))) {
      score += 25
    }
  }

  // Recent activity
  if (contact.lastActivity) {
    const daysSince = (Date.now() - new Date(contact.lastActivity).getTime()) / (1000 * 60 * 60 * 24)
    if (daysSince < 7) score += 20
    else if (daysSince < 30) score += 10
  }

  // Custom criteria
  if (criteria.industry && contact.industry === criteria.industry) {
    score += 15
  }

  if (criteria.location && contact.location === criteria.location) {
    score += 10
  }

  // Determine category based on score
  if (score >= 70) return 'hot'
  if (score >= 40) return 'warm'
  if (score >= 20) return 'cold'
  return 'unqualified'
}