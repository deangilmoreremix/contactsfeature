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
    // Accept batch { leads, qualificationRules } and single { contactId, contact, businessContext } shapes.
    const single = !Array.isArray(body.leads) && body.contact && typeof body.contact === 'object'
    const leads: any[] = Array.isArray(body.leads) ? body.leads : single ? [body.contact] : []
    if (leads.length > MAX_ITEMS) throw new HttpError(400, `At most ${MAX_ITEMS} leads are allowed per request`)
    const rules = body.qualificationRules ?? {}
    const businessContext: string | undefined = capString(body.businessContext, 2000) || undefined

    if (leads.length === 0) {
      return jsonResponse({ error: 'leads (array) or contact is required' }, 400)
    }

    // DEMO path: rule-based heuristic, no API call.
    const result: any = body.demo === true
      ? { ...(await qualifyLeads(leads, rules)), model: 'demo', demo: true }
      : await qualifyLeadsWithAI(leads, rules, businessContext)

    if (single) {
      const first = Object.values(result.leads).flat()[0] as any
      return jsonResponse({
        ...result,
        contactId: body.contactId ?? body.contact?.id ?? null,
        ...(first?.qualification ? { qualification: first.qualification, ...first.qualification } : {}),
      }, 200)
    }
    return jsonResponse(result, 200)
  } catch (error) {
    return handleError(error, requestId, 'smart-qualify', req)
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

async function qualifyLeadsWithAI(leads: any[], rules: any, businessContext?: string) {
  const buckets: Record<string, any[]> = { qualified: [], unqualified: [], needsMoreInfo: [] }
  const failed: any[] = []
  let modelUsed = ''

  const instructions = `You are a B2B lead-qualification analyst (BANT-style: budget, authority, need, timeline). Qualify each lead using ONLY the lead data, the qualification rules and the business context supplied.
- status: "qualified" (enough evidence of fit and intent), "needsMoreInfo" (promising but key facts are missing), or "unqualified" (clear poor fit).
- Never invent budget, timeline, titles or pain points. Anything not in the data goes in requirements as something to find out.
- score 0-100; reasons cite the specific supplied facts; requirements list missing information; nextSteps are concrete actions.
- confidence 0-1 reflects how complete the lead data is. Return one result per input index.`

  for (let start = 0; start < leads.length; start += CHUNK_SIZE) {
    const chunk = leads.slice(start, start + CHUNK_SIZE)
    const input = `Qualification rules: ${JSON.stringify(rules ?? {})}\nBusiness context: ${businessContext ?? 'not provided'}\n\nLeads (index = position):\n` +
      JSON.stringify(chunk.map((c, i) => ({ index: i, ...c })), (_k, v) => typeof v === 'string' ? v.slice(0, 500) : v)

    const { data, model } = await createStructured<{
      results: Array<{ index: number; status: string; score: number; confidence: number; reasons: string[]; requirements: string[]; nextSteps: string[] }>
    }>({
      tier: 'thinking',
      instructions,
      input,
      schemaName: 'smart_qualify',
      maxOutputTokens: 600 + chunk.length * 250,
      schema: {
        type: 'object',
        properties: {
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                status: { type: 'string', enum: ['qualified', 'unqualified', 'needsMoreInfo'] },
                score: { type: 'integer' },
                confidence: { type: 'number' },
                reasons: { type: 'array', items: { type: 'string' } },
                requirements: { type: 'array', items: { type: 'string' } },
                nextSteps: { type: 'array', items: { type: 'string' } },
              },
              required: ['index', 'status', 'score', 'confidence', 'reasons', 'requirements', 'nextSteps'],
            },
          },
        },
        required: ['results'],
      },
    })
    modelUsed = model

    const byIndex = new Map(data.results.map((r) => [r.index, r]))
    chunk.forEach((lead, i) => {
      const r = byIndex.get(i)
      if (!r || !buckets[r.status]) {
        failed.push({ lead, error: 'Model returned no qualification for this lead' })
        return
      }
      buckets[r.status].push({
        ...lead,
        qualification: {
          score: Math.max(0, Math.min(100, Math.round(r.score))),
          status: r.status,
          reasons: r.reasons,
          requirements: r.requirements,
          nextSteps: r.nextSteps,
          confidence: Math.max(0, Math.min(1, r.confidence)),
        },
        qualifiedAt: new Date().toISOString(),
      })
    })
  }

  return {
    leads: buckets,
    summary: {
      total: leads.length,
      qualified: buckets.qualified.length,
      unqualified: buckets.unqualified.length,
      needsMoreInfo: buckets.needsMoreInfo.length,
      failed: failed.length,
    },
    failed,
    model: modelUsed,
  }
}

async function qualifyLeads(leads: any[], rules: any = {}) {
  const qualified: Record<string, any[]> = {
    qualified: [],
    unqualified: [],
    needsMoreInfo: []
  }

  for (const lead of leads) {
    const qualification = await qualifyLead(lead, rules)
    qualified[qualification.status].push({
      ...lead,
      qualification,
      qualifiedAt: new Date().toISOString()
    })
  }

  return {
    leads: qualified,
    summary: {
      total: leads.length,
      qualified: qualified.qualified.length,
      unqualified: qualified.unqualified.length,
      needsMoreInfo: qualified.needsMoreInfo.length
    }
  }
}

async function qualifyLead(lead: any, rules: any) {
  let score = 0
  const reasons = []
  const requirements = []

  // Budget qualification
  if (rules.budgetRequired) {
    if (lead.budget && lead.budget >= rules.minBudget) {
      score += 25
      reasons.push('Budget meets requirements')
    } else {
      requirements.push('Budget information needed')
    }
  }

  // Timeline qualification
  if (rules.timelineRequired) {
    if (lead.timeline && lead.timeline <= rules.maxTimeline) {
      score += 20
      reasons.push('Timeline is acceptable')
    } else {
      requirements.push('Timeline clarification needed')
    }
  }

  // Authority qualification
  if (lead.jobTitle) {
    const decisionMakers = ['ceo', 'cto', 'cfo', 'vp', 'director', 'manager']
    if (decisionMakers.some(title => lead.jobTitle.toLowerCase().includes(title))) {
      score += 30
      reasons.push('Decision maker identified')
    } else {
      requirements.push('Decision maker access needed')
    }
  }

  // Need qualification
  if (lead.painPoints && lead.painPoints.length > 0) {
    score += 15
    reasons.push('Clear need identified')
  } else {
    requirements.push('Need identification required')
  }

  // Company size
  if (rules.minCompanySize && lead.companySize) {
    if (lead.companySize >= rules.minCompanySize) {
      score += 10
      reasons.push('Company size meets requirements')
    }
  }

  // Determine qualification status
  let status = 'unqualified'
  if (score >= 70) {
    status = 'qualified'
  } else if (requirements.length > 0) {
    status = 'needsMoreInfo'
  }

  return {
    score,
    status,
    reasons,
    requirements,
    nextSteps: generateNextSteps(status, requirements)
  }
}

function generateNextSteps(status: string, requirements: string[]) {
  const steps = []

  if (status === 'qualified') {
    steps.push('Schedule product demo')
    steps.push('Send proposal')
    steps.push('Assign account manager')
  } else if (status === 'needsMoreInfo') {
    requirements.forEach(req => {
      if (req.includes('Budget')) {
        steps.push('Send budget questionnaire')
      } else if (req.includes('Timeline')) {
        steps.push('Schedule timeline discussion')
      } else if (req.includes('Decision maker')) {
        steps.push('Request introduction to decision maker')
      } else if (req.includes('Need')) {
        steps.push('Schedule discovery call')
      }
    })
  } else {
    steps.push('Add to nurture campaign')
    steps.push('Send educational content')
  }

  return steps
}