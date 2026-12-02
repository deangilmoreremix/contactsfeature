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

    const { message, context, contactData, demo } = __body

    if (typeof message !== 'string' || !message.trim()) {
      return jsonResponse({ error: 'Missing "message" in request body' }, 400)
    }

    // Demo contacts keep the original template responses; everything else uses the Responses API.
    if (demo === true) {
      const response = await generateInstantResponse(message, context ?? {}, contactData ?? {})
      return jsonResponse(response)
    }

    try {
      const response = await generateAiInstantResponse(message, context ?? {}, contactData ?? {})
      return jsonResponse(response)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'instant-response', req)
  }
}))

async function generateInstantResponse(message: string, context: any = {}, contactData: any = {}) {
  // Analyze the incoming message
  const messageAnalysis = await analyzeMessage(message)

  // Generate contextual response based on contact data and context
  const response = await craftResponse(messageAnalysis, context, contactData)

  // Add response metadata
  response.metadata = {
    generatedAt: new Date().toISOString(),
    responseTime: Date.now(),
    confidence: calculateConfidence(messageAnalysis, contactData),
    contextUsed: Object.keys(context).length,
    contactDataUsed: Object.keys(contactData).length
  }

  return response
}

async function analyzeMessage(message: string) {
  return {
    type: detectMessageType(message),
    sentiment: analyzeSentiment(message),
    intent: detectIntent(message),
    urgency: detectUrgency(message),
    topics: extractTopics(message),
    entities: extractEntities(message),
    length: message.length,
    language: detectLanguage(message)
  }
}

async function craftResponse(analysis: any, context: any, contactData: any) {
  let response = {
    text: '',
    suggestions: [],
    actions: [],
    followUp: null
  }

  // Generate response based on message type and intent
  switch (analysis.intent) {
    case 'question':
      response = await handleQuestion(analysis, context, contactData)
      break
    case 'request':
      response = await handleRequest(analysis, context, contactData)
      break
    case 'complaint':
      response = await handleComplaint(analysis, context, contactData)
      break
    case 'praise':
      response = await handlePraise(analysis, context, contactData)
      break
    default:
      response = await handleGeneral(analysis, context, contactData)
  }

  return response
}

async function handleQuestion(analysis: any, context: any, contactData: any) {
  const responses = {
    pricing: `I'd be happy to discuss pricing with you. Our packages are designed to fit different business needs. Would you like me to send you our pricing guide?`,
    features: `Great question about our features! We offer comprehensive solutions including ${context.features?.slice(0, 3).join(', ')}. Would you like a demo?`,
    timeline: `Our typical implementation timeline is ${context.timeline || '2-4 weeks'} depending on your specific requirements.`,
    support: `We provide 24/7 support through multiple channels. Our average response time is under 2 hours.`
  }

  const topic = analysis.topics[0] || 'general'
  const response = responses[topic] || `Thank you for your question. Let me connect you with the right team member to provide a detailed answer.`

  return {
    text: response,
    suggestions: ['Schedule a call', 'Send documentation', 'Connect with specialist'],
    actions: ['schedule_call', 'send_docs'],
    followUp: 'follow_up_call'
  }
}

async function handleRequest(analysis: any, context: any, contactData: any) {
  return {
    text: `I understand you're looking for ${analysis.topics.join(', ')}. I'd be happy to help you with this request.`,
    suggestions: ['Start process', 'Provide more details', 'Schedule consultation'],
    actions: ['start_process', 'schedule_consultation'],
    followUp: 'process_request'
  }
}

async function handleComplaint(analysis: any, context: any, contactData: any) {
  return {
    text: `I'm sorry to hear about your experience. I truly apologize for any inconvenience this has caused. Let me help resolve this issue immediately.`,
    suggestions: ['Escalate to manager', 'Schedule resolution call', 'Offer compensation'],
    actions: ['escalate', 'schedule_resolution', 'offer_compensation'],
    followUp: 'resolution_followup'
  }
}

async function handlePraise(analysis: any, context: any, contactData: any) {
  return {
    text: `Thank you so much for the kind words! We're thrilled that you're happy with our service. Your feedback means a lot to us.`,
    suggestions: ['Share testimonial', 'Refer a friend', 'Upgrade services'],
    actions: ['request_testimonial', 'referral_program'],
    followUp: 'thank_you_followup'
  }
}

async function handleGeneral(analysis: any, context: any, contactData: any) {
  const greeting = contactData.name ? `Hi ${contactData.name}! ` : 'Hello! '

  return {
    text: `${greeting}Thank you for reaching out. How can I help you today?`,
    suggestions: ['Learn more', 'Schedule demo', 'Speak with team'],
    actions: ['learn_more', 'schedule_demo', 'connect_team'],
    followUp: 'general_followup'
  }
}

function detectMessageType(message: string): string {
  const lowerMessage = message.toLowerCase()

  if (lowerMessage.includes('?')) return 'question'
  if (lowerMessage.includes('please') || lowerMessage.includes('can you') || lowerMessage.includes('would you')) return 'request'
  if (lowerMessage.includes('problem') || lowerMessage.includes('issue') || lowerMessage.includes('wrong')) return 'complaint'
  if (lowerMessage.includes('great') || lowerMessage.includes('excellent') || lowerMessage.includes('amazing')) return 'praise'

  return 'general'
}

function analyzeSentiment(message: string): string {
  const positiveWords = ['great', 'excellent', 'amazing', 'wonderful', 'fantastic', 'love', 'happy', 'good']
  const negativeWords = ['bad', 'terrible', 'awful', 'hate', 'angry', 'disappointed', 'poor', 'wrong']

  const lowerMessage = message.toLowerCase()
  let positiveScore = 0
  let negativeScore = 0

  positiveWords.forEach(word => {
    if (lowerMessage.includes(word)) positiveScore++
  })

  negativeWords.forEach(word => {
    if (lowerMessage.includes(word)) negativeScore++
  })

  if (positiveScore > negativeScore) return 'positive'
  if (negativeScore > positiveScore) return 'negative'
  return 'neutral'
}

function detectIntent(message: string): string {
  const lowerMessage = message.toLowerCase()

  if (lowerMessage.includes('?') || lowerMessage.includes('what') || lowerMessage.includes('how') || lowerMessage.includes('when')) {
    return 'question'
  }
  if (lowerMessage.includes('please') || lowerMessage.includes('can you') || lowerMessage.includes('would you') || lowerMessage.includes('need')) {
    return 'request'
  }
  if (lowerMessage.includes('problem') || lowerMessage.includes('issue') || lowerMessage.includes('wrong') || lowerMessage.includes('bad')) {
    return 'complaint'
  }
  if (lowerMessage.includes('great') || lowerMessage.includes('excellent') || lowerMessage.includes('amazing') || lowerMessage.includes('love')) {
    return 'praise'
  }

  return 'general'
}

function detectUrgency(message: string): string {
  const urgentWords = ['urgent', 'asap', 'immediately', 'emergency', 'critical', 'fast', 'quick', 'rush']
  const lowerMessage = message.toLowerCase()

  return urgentWords.some(word => lowerMessage.includes(word)) ? 'high' : 'normal'
}

function extractTopics(message: string): string[] {
  const topics = []
  const lowerMessage = message.toLowerCase()

  if (lowerMessage.includes('price') || lowerMessage.includes('cost') || lowerMessage.includes('pricing')) {
    topics.push('pricing')
  }
  if (lowerMessage.includes('feature') || lowerMessage.includes('function') || lowerMessage.includes('capability')) {
    topics.push('features')
  }
  if (lowerMessage.includes('time') || lowerMessage.includes('timeline') || lowerMessage.includes('schedule')) {
    topics.push('timeline')
  }
  if (lowerMessage.includes('support') || lowerMessage.includes('help') || lowerMessage.includes('assist')) {
    topics.push('support')
  }

  return topics.length > 0 ? topics : ['general']
}

function extractEntities(message: string): any {
  // Simple entity extraction - could be enhanced with AI
  return {
    emails: message.match(/[\w.-]+@[\w.-]+\.\w+/g) || [],
    phones: message.match(/[\+]?[\d\s\-\(\)]{10,}/g) || [],
    urls: message.match(/https?:\/\/[^\s]+/g) || []
  }
}

function detectLanguage(message: string): string {
  // Simple language detection - could be enhanced
  return 'english'
}

function calculateConfidence(analysis: any, contactData: any): number {
  let confidence = 50

  // Higher confidence for clear intents
  if (analysis.intent !== 'general') confidence += 20

  // Higher confidence with contact data
  if (contactData.name) confidence += 10
  if (contactData.company) confidence += 10

  // Higher confidence for shorter, clearer messages
  if (analysis.length < 100) confidence += 10

  return Math.min(100, confidence)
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
  console.error('[instant-response] AI call failed:', message)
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

const INSTANT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'The reply to send, ready to use.' },
    suggestions: { type: 'array', items: { type: 'string' }, description: 'Up to 3 short next-step suggestions for the user.' },
    actions: { type: 'array', items: { type: 'string' }, description: 'Machine-friendly snake_case action ids, e.g. schedule_call, send_docs, escalate.' },
    followUp: { type: ['string', 'null'], description: 'snake_case follow-up id or null.' },
    analysis: {
      type: 'object',
      properties: {
        intent: { type: 'string', enum: ['question', 'request', 'complaint', 'praise', 'general'] },
        sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
        urgency: { type: 'string', enum: ['high', 'normal'] },
        topics: { type: 'array', items: { type: 'string' } },
        language: { type: 'string' },
      },
      required: ['intent', 'sentiment', 'urgency', 'topics', 'language'],
    },
    confidence: { type: 'integer', description: '0-100. Lower when the reply depends on information that was not supplied.' },
  },
  required: ['text', 'suggestions', 'actions', 'followUp', 'analysis', 'confidence'],
}

async function generateAiInstantResponse(message: string, context: any, contactData: any) {
  const { data: result, model } = await createStructured<any>({
    tier: 'fast',
    instructions: [
      'You draft instant replies to inbound messages for a solopreneur using a CRM.',
      'Write the reply in the same language as the inbound message. Keep it concise, warm and professional.',
      'Use ONLY the context and contact data supplied. Never invent prices, features, timelines, policies, discounts, promises or past interactions.',
      'If the message asks for something the supplied context does not cover, acknowledge it and say you will follow up with specifics, instead of guessing.',
      'Do not claim that an action has already been taken (booking, refund, escalation); only offer or propose it.',
      'For complaints, apologise sincerely without admitting liability for specifics you do not know.',
      'Lower confidence when the reply relies on information that was not supplied.',
    ].join('\n'),
    input: `Inbound message:\n"""\n${message.slice(0, 6000)}\n"""\n\nContact data (JSON):\n${compact(contactData, 6000)}\n\nBusiness context (JSON):\n${compact(context, 8000)}`,
    schema: INSTANT_SCHEMA,
    schemaName: 'instant_reply',
    maxOutputTokens: 900,
  })

  return {
    text: result.text,
    suggestions: result.suggestions,
    actions: result.actions,
    followUp: result.followUp,
    analysis: result.analysis,
    metadata: {
      generatedAt: new Date().toISOString(),
      responseTime: Date.now(),
      confidence: result.confidence,
      contextUsed: Object.keys(context || {}).length,
      contactDataUsed: Object.keys(contactData || {}).length,
      model,
    },
  }
}
