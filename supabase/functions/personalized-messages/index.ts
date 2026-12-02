import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createStructured } from "../_shared/responses.ts"
import { isUserKeyError } from "../_shared/userKeys.ts"
import { isDemoRequest } from "../_shared/demo.ts"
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

    // Two request styles are in use:
    //   { contactData, context: { channel, purpose, tone, senderName, senderCompany } }
    //   { contact, platform, purpose, tone, length }   (useEmailAI hook)
    const contactData = body.contactData ?? body.contact
    const context = { ...(body.context ?? {}) }
    for (const key of ['channel', 'platform', 'purpose', 'tone', 'length', 'senderName', 'senderCompany']) {
      if (context[key] === undefined && body[key] !== undefined) context[key] = body[key]
    }
    if (!context.channel && context.platform) context.channel = context.platform

    if (!contactData || typeof contactData !== 'object') {
      return jsonResponse({ error: 'Missing "contactData" (or "contact") in request body' }, 400)
    }

    // Demo contacts keep the original template output; everything else uses the Responses API.
    if (isDemoRequest(body)) {
      const personalizedMessage = await generatePersonalizedMessage(contactData, context)
      return jsonResponse({ ...personalizedMessage, model: 'demo', demo: true })
    }

    try {
      const personalizedMessage = await generateAiPersonalizedMessage(contactData, context)
      return jsonResponse(personalizedMessage)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'personalized-messages', req)
  }
}))

async function generatePersonalizedMessage(contactData: any, context: any = {}) {
  const { channel, purpose, tone } = context

  let message = ''

  switch (channel) {
    case 'email':
      message = await generatePersonalizedEmail(contactData, context)
      break
    case 'sms':
      message = await generatePersonalizedSMS(contactData, context)
      break
    case 'linkedin':
      message = await generatePersonalizedLinkedIn(contactData, context)
      break
    case 'call':
      message = await generateCallScript(contactData, context)
      break
    default:
      message = await generateGenericMessage(contactData, context)
  }

  return {
    message,
    channel: channel || 'generic',
    personalizationScore: calculatePersonalizationScore(contactData, message),
    generatedAt: new Date().toISOString(),
    contactId: contactData.id
  }
}

async function generatePersonalizedEmail(contactData: any, context: any) {
  const { firstName, lastName, company, jobTitle, industry } = contactData
  const { senderName, senderCompany, purpose } = context

  let greeting = 'Hi'
  if (firstName) {
    greeting = `Hi ${firstName}`
  } else if (contactData.name) {
    greeting = `Hi ${contactData.name.split(' ')[0]}`
  }

  let body = ''

  // Company reference
  if (company) {
    body += `I noticed you're at ${company}`
    if (jobTitle) {
      body += ` as ${jobTitle}`
    }
    body += '. '
  }

  // Industry reference
  if (industry) {
    body += `Working in the ${industry} space, I thought you might be interested in `
  } else {
    body += 'I wanted to reach out because '
  }

  // Purpose-based content
  switch (purpose) {
    case 'introduction':
      body += 'learning more about your work and exploring potential collaboration opportunities.'
      break
    case 'followup':
      body += 'following up on our previous conversation.'
      break
    case 'proposal':
      body += 'sharing a proposal that I believe would be valuable for your team.'
      break
    case 'checkin':
      body += 'checking in to see how things are going with your current projects.'
      break
    default:
      body += 'connecting with you.'
  }

  const closing = `\n\nBest regards,\n${senderName || 'Your Name'}\n${senderCompany || 'Your Company'}`

  return `${greeting},\n\n${body}${closing}`
}

async function generatePersonalizedSMS(contactData: any, context: any) {
  const { firstName, company } = contactData
  const { senderName, purpose } = context

  let message = ''

  if (firstName) {
    message = `Hi ${firstName}`
  } else {
    message = 'Hi'
  }

  if (company) {
    message += ` from ${company}`
  }

  message += ', '

  switch (purpose) {
    case 'reminder':
      message += 'this is a friendly reminder about our upcoming meeting.'
      break
    case 'followup':
      message += 'thanks for our conversation! Would you be available for a quick call this week?'
      break
    case 'checkin':
      message += 'hope you\'re doing well! Any updates on the project we discussed?'
      break
    default:
      message += 'hope this message finds you well.'
  }

  message += ` - ${senderName || 'Your Name'}`

  return message
}

async function generatePersonalizedLinkedIn(contactData: any, context: any) {
  const { firstName, lastName, company, jobTitle, industry } = contactData
  const { senderName, senderCompany, purpose } = context

  let message = ''

  if (firstName) {
    message = `Hi ${firstName}`
    if (lastName) {
      message += ` ${lastName}`
    }
  } else {
    message = 'Hi'
  }

  message += ',\n\n'

  // Reference their profile
  if (company && jobTitle) {
    message += `I see you're ${jobTitle} at ${company}. `
  } else if (company) {
    message += `I see you're at ${company}. `
  }

  // Connection reason
  if (industry) {
    message += `As someone also working in ${industry}, `
  } else {
    message += 'I '
  }

  switch (purpose) {
    case 'connection':
      message += 'would love to connect and learn more about your experience.'
      break
    case 'collaboration':
      message += 'thought we might have some opportunities to collaborate.'
      break
    case 'insight':
      message += 'came across an article that I thought would interest you.'
      break
    default:
      message += 'wanted to reach out and connect.'
  }

  message += `\n\nBest,\n${senderName || 'Your Name'}\n${senderCompany || 'Your Company'}`

  return message
}

async function generateCallScript(contactData: any, context: any) {
  const { firstName, company, jobTitle } = contactData
  const { senderName, purpose } = context

  let script = `Hi ${firstName || 'there'}, this is ${senderName || 'calling'} from ${context.senderCompany || 'our company'}. `

  if (company) {
    script += `I'm calling regarding ${company}`
    if (jobTitle) {
      script += ` and your role as ${jobTitle}`
    }
    script += '. '
  }

  switch (purpose) {
    case 'introduction':
      script += 'I was hoping to introduce myself and learn a bit about your current projects.'
      break
    case 'followup':
      script += 'I wanted to follow up on the email I sent last week.'
      break
    case 'meeting':
      script += 'I was wondering if you\'d be available for a brief call to discuss how we might work together.'
      break
    default:
      script += 'I was hoping to connect and see if there are any opportunities to collaborate.'
  }

  script += '\n\nDo you have a few minutes to speak now, or would there be a better time?'

  return script
}

async function generateGenericMessage(contactData: any, context: any) {
  const { firstName, company } = contactData
  const { senderName, purpose } = context

  let message = `Hi ${firstName || 'there'}`

  if (company) {
    message += ` at ${company}`
  }

  message += ',\n\n'

  switch (purpose) {
    case 'introduction':
      message += 'I wanted to introduce myself and explore potential opportunities to connect.'
      break
    case 'followup':
      message += 'I wanted to follow up on our previous conversation.'
      break
    case 'proposal':
      message += 'I have a proposal that I believe would be valuable for you.'
      break
    default:
      message += 'I wanted to reach out and connect.'
  }

  message += `\n\nBest regards,\n${senderName || 'Your Name'}`

  return message
}

function calculatePersonalizationScore(contactData: any, message: string): number {
  let score = 50 // Base score

  // Name usage
  if (contactData.firstName && message.includes(contactData.firstName)) {
    score += 15
  }

  // Company reference
  if (contactData.company && message.toLowerCase().includes(contactData.company.toLowerCase())) {
    score += 15
  }

  // Job title reference
  if (contactData.jobTitle && message.toLowerCase().includes(contactData.jobTitle.toLowerCase())) {
    score += 10
  }

  // Industry reference
  if (contactData.industry && message.toLowerCase().includes(contactData.industry.toLowerCase())) {
    score += 10
  }

  return Math.min(100, score)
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
  console.error('[personalized-messages] AI call failed:', message)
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

const MESSAGE_SCHEMA = {
  type: 'object',
  properties: {
    message: { type: 'string', description: 'The final message, ready to send. No placeholders such as [Name] or "Your Name".' },
    subject: { type: ['string', 'null'], description: 'Subject line for email, otherwise null.' },
    abTestVariants: { type: 'array', items: { type: 'string' }, description: 'Exactly two alternative versions of the message with a different angle.' },
    personalizationPoints: { type: 'array', items: { type: 'string' }, description: 'The contact facts from the supplied data that the message uses.' },
    confidence: { type: 'integer', description: '0-100. Lower when the contact data is thin and the message is mostly generic.' },
  },
  required: ['message', 'subject', 'abTestVariants', 'personalizationPoints', 'confidence'],
}

// Hard maximum characters per channel.
const CHANNEL_MAX: Record<string, number> = {
  linkedin: 600,
  twitter: 280,
  sms: 320,
  whatsapp: 600,
  email: 1200,
  call: 900,
}

const LENGTH_FACTORS: Record<string, { min: number; ideal: number; max: number }> = {
  short: { min: 0.15, ideal: 0.3, max: 0.4 },
  medium: { min: 0.4, ideal: 0.55, max: 0.7 },
  long: { min: 0.7, ideal: 0.85, max: 1 },
}

function characterLimit(channel: string, length: string) {
  const hardMax = CHANNEL_MAX[channel] ?? 800
  const f = LENGTH_FACTORS[length] ?? LENGTH_FACTORS.medium
  return {
    min: Math.round(hardMax * f.min),
    max: Math.round(hardMax * f.max),
    ideal: Math.round(hardMax * f.ideal),
  }
}

async function generateAiPersonalizedMessage(contactData: any, context: any) {
  const channel = String(context.channel || 'email').toLowerCase()
  const purpose = String(context.purpose || 'introduction')
  const tone = String(context.tone || 'professional')
  const length = String(context.length || 'medium').toLowerCase()
  const limit = characterLimit(channel, length)

  const senderLines = [
    context.senderName ? `Sender name: ${context.senderName}` : 'Sender name: not provided (do not sign with a placeholder; end naturally or sign off without a name)',
    context.senderCompany ? `Sender company: ${context.senderCompany}` : 'Sender company: not provided',
  ].join('\n')

  const { data: result, model } = await createStructured<any>({
    tier: 'default',
    instructions: [
      `You write a single ${channel} message for a solopreneur reaching out to a CRM contact.`,
      `Purpose: ${purpose}. Tone: ${tone}. Target length: ${limit.ideal} characters (between ${limit.min} and ${limit.max}); never exceed ${CHANNEL_MAX[channel] ?? 800} characters.`,
      'Personalise ONLY with facts present in the supplied contact data and notes. Never invent shared history, mutual connections, recent news, funding, awards, article references, metrics or meetings.',
      'If the contact data is thin, write a short, honest, relevant message and lower confidence; do not pad with fake specifics.',
      'Do not use placeholders such as [Name], {{first_name}} or "Your Name". Do not claim to have seen their profile, website or posts unless the data includes it.',
      'No emojis unless the tone calls for it. For call, write a short spoken script. For sms/twitter keep to plain text.',
      'abTestVariants must contain exactly two alternatives with a different angle or opening, same facts only.',
    ].join('\n'),
    input: `Contact (JSON):\n${compact(contactData, 8000)}\n\n${senderLines}\n\nExtra context (JSON):\n${compact({ ...context, channel: undefined }, 4000)}\nToday's date: ${todayIso()}`,
    schema: MESSAGE_SCHEMA,
    schemaName: 'personalized_message',
    maxOutputTokens: 1500,
  })

  const message: string = result.message
  return {
    message,
    subject: result.subject,
    channel,
    platform: channel,
    purpose,
    tone,
    characterCount: message.length,
    characterLimit: limit,
    confidence: result.confidence,
    personalizationScore: result.confidence,
    personalizationPoints: result.personalizationPoints,
    abTestVariants: result.abTestVariants,
    model,
    generatedAt: new Date().toISOString(),
    contactId: contactData.id,
  }
}
