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

    const { data, insightType, demo } = __body

    if (data === undefined || data === null) {
      return jsonResponse({ error: 'Missing "data" in request body' }, 400)
    }

    // Demo contacts keep the original heuristic output; everything else uses the Responses API.
    if (demo === true) {
      const insights = await generateInsights(data, insightType)
      return jsonResponse(insights)
    }

    try {
      const insights = await generateAiInsights(data, insightType)
      return jsonResponse(insights)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'ai-insights', req)
  }
}))

async function generateInsights(data: any, type: string) {
  const insights = {
    patterns: [],
    recommendations: [],
    predictions: [],
    risks: [],
    opportunities: []
  }

  switch (type) {
    case 'contact':
      return await analyzeContactInsights(data)
    case 'engagement':
      return await analyzeEngagementInsights(data)
    case 'pipeline':
      return await analyzePipelineInsights(data)
    default:
      return await analyzeGeneralInsights(data)
  }
}

async function analyzeContactInsights(contact: any) {
  const insights = {
    summary: `Contact ${contact.name || 'Unknown'} has ${contact.engagementCount || 0} engagements`,
    keyPoints: [],
    recommendations: [],
    score: Math.floor(Math.random() * 40) + 60 // Placeholder scoring
  }

  if (contact.email) {
    insights.keyPoints.push('Has email address for communication')
  }

  if (contact.company) {
    insights.keyPoints.push(`Works at ${contact.company}`)
    insights.recommendations.push('Research company for personalized outreach')
  }

  if (contact.lastActivity) {
    const daysSince = Math.floor((Date.now() - new Date(contact.lastActivity).getTime()) / (1000 * 60 * 60 * 24))
    if (daysSince > 30) {
      insights.recommendations.push('Send follow-up email to re-engage')
    }
  }

  return insights
}

async function analyzeEngagementInsights(engagementData: any) {
  return {
    summary: 'Engagement analysis completed',
    trends: [],
    recommendations: ['Increase email open rates', 'Schedule follow-up calls'],
    score: 75
  }
}

async function analyzePipelineInsights(pipelineData: any) {
  return {
    summary: 'Pipeline analysis completed',
    bottlenecks: [],
    recommendations: ['Focus on high-value leads', 'Improve conversion rates'],
    score: 82
  }
}

async function analyzeGeneralInsights(data: any) {
  return {
    summary: 'General insights generated',
    patterns: ['Consistent engagement', 'Growing interest'],
    recommendations: ['Continue current strategy', 'Explore new channels'],
    score: 78
  }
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
  console.error('[ai-insights] AI call failed:', message)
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

// ---------------------------------------------------------------------------
// Real AI path (OpenAI Responses API)
// ---------------------------------------------------------------------------

const INSIGHT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Two or three sentences grounded only in the supplied data.' },
    keyPoints: { type: 'array', items: { type: 'string' }, description: 'Facts taken directly from the data.' },
    trends: { type: 'array', items: { type: 'string' }, description: 'Trends visible in the supplied data only.' },
    bottlenecks: { type: 'array', items: { type: 'string' }, description: 'Pipeline bottlenecks visible in the data only.' },
    patterns: { type: 'array', items: { type: 'string' } },
    recommendations: { type: 'array', items: { type: 'string' }, description: 'Specific, actionable next steps.' },
    risks: { type: 'array', items: { type: 'string' } },
    opportunities: { type: 'array', items: { type: 'string' } },
    dataGaps: { type: 'array', items: { type: 'string' }, description: 'Important information that is missing from the data.' },
    confidence: { type: 'integer', description: '0-100. Lower when the data is thin.' },
    score: { type: ['integer', 'null'], description: '0-100 overall health/priority score, or null if the data cannot support one.' },
  },
  required: [
    'summary', 'keyPoints', 'trends', 'bottlenecks', 'patterns', 'recommendations',
    'risks', 'opportunities', 'dataGaps', 'confidence', 'score',
  ],
}

const INSIGHT_FOCUS: Record<string, string> = {
  contact: 'Analyze a single contact: who they are, engagement, what to do next. Fill keyPoints and recommendations; leave trends, bottlenecks and patterns empty unless the data clearly supports them.',
  engagement: 'Analyze engagement data (opens, clicks, replies, activity). Fill trends and recommendations.',
  pipeline: 'Analyze a sales pipeline. Fill bottlenecks and recommendations.',
}

async function generateAiInsights(data: any, type: string) {
  const kind = INSIGHT_FOCUS[type] ? type : 'general'
  const focus = INSIGHT_FOCUS[kind] ?? 'Provide general CRM insights. Fill patterns and recommendations.'

  const { data: result, citations, model } = await createStructured<any>({
    tier: 'thinking',
    instructions: [
      'You are a CRM analyst for a solopreneur sales team.',
      focus,
      'Use ONLY the data supplied in the user message. Never invent facts, names, numbers, dates, companies or events.',
      'If a field is missing, say so in dataGaps instead of guessing. When the data is thin, lower confidence and keep recommendations generic but honest.',
      'Do not infer sensitive personal attributes (gender, ethnicity, age, income, health).',
      `Today's date is ${new Date().toISOString().slice(0, 10)}.`,
    ].join('\n'),
    input: `Insight type: ${kind}\n\nData (JSON):\n${compact(data)}`,
    schema: INSIGHT_SCHEMA,
    schemaName: 'crm_insights',
    maxOutputTokens: 2000,
  })

  return {
    insightType: kind,
    ...result,
    model,
    citations,
    generatedAt: new Date().toISOString(),
  }
}
