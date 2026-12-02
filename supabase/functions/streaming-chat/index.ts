import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createStructured, failFromResponse, resolveOpenAiKey } from "../_shared/responses.ts"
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
    // The demo path is the one intentionally unauthenticated path in this project: it makes no OpenAI or
    // database call and returns canned text, so the body (size-limited) is read first to detect it.
    // Every non-demo request must pass requireUser + quota before ANY OpenAI call or database read.
    const __body = await readJsonLimited(req, 100_000)

    const { message, conversationId, context, stream, demo, history } = __body

    if (typeof message !== 'string' || !message.trim()) {
      return jsonResponse({ error: 'Missing "message" in request body' }, 400)
    }
    if (message.length > 8000) {
      return jsonResponse({ error: 'Message too long' }, 413)
    }

    // Demo contacts keep the original canned replies; everything else uses the Responses API.
    if (demo === true) {
      if (stream) {
        return await handleStreamingChat(capString(message, 8000), capString(conversationId, 100), context ?? {}, undefined)
      }
      const response = await generateChatResponse(capString(message, 8000), capString(conversationId, 100), context ?? {})
      return jsonResponse({ ...response, demo: true })
    }

    // Real chat: signed-in user + daily quota, before any database read or OpenAI call.
    const auth = await requireUser(req)
    await consumeQuota(auth)
    const supabaseClient = auth.userClient

    const chatContext = context && typeof context === 'object' ? context : {}
    // Chat history is not persisted server-side; the client may pass it as `history` (or `context.history`).
    const priorMessages = sanitizeHistory(history ?? chatContext.history)
    const crmContext = await loadChatContext(supabaseClient, chatContext.contactId)
    const instructions = buildChatInstructions(crmContext, chatContext)

    if (stream) {
      return await streamAiChat(message, priorMessages, instructions, auth.user.id)
    }

    try {
      const response = await generateAiChatResponse(message, priorMessages, instructions, auth.user.id)
      return jsonResponse(response)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'streaming-chat', req)
  }
}))

async function handleStreamingChat(message: string, conversationId: string, context: any, supabaseClient: any) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      generateStreamingResponse(message, conversationId, context, controller, encoder, supabaseClient)
    }
  })

  return new Response(stream, {
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
}

async function generateStreamingResponse(
  message: string,
  conversationId: string,
  context: any,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
  supabaseClient: any
) {
  try {
    // Get conversation history
    const conversationHistory = await getConversationHistory(conversationId, supabaseClient)

    // Generate response in chunks
    const fullResponse = await generateChatResponse(message, conversationId, context)
    const words = fullResponse.content.split(' ')

    // Stream response word by word
    for (let i = 0; i < words.length; i++) {
      const chunk = words[i] + (i < words.length - 1 ? ' ' : '')
      const data = {
        type: 'chunk',
        content: chunk,
        done: false
      }

      controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))

      // Simulate typing delay
      await new Promise(resolve => setTimeout(resolve, 50))
    }

    // Send completion signal
    const completionData = {
      type: 'done',
      content: '',
      done: true,
      metadata: fullResponse.metadata
    }

    controller.enqueue(encoder.encode(`data: ${JSON.stringify(completionData)}\n\n`))

    // Save the response to conversation history
    await saveMessage(conversationId, 'assistant', fullResponse.content, supabaseClient)

  } catch (error) {
    const errorData = {
      type: 'error',
      content: 'Chat request failed',
      done: true
    }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(errorData)}\n\n`))
  } finally {
    controller.close()
  }
}

async function generateChatResponse(message: string, conversationId: string, context: any) {
  // Save user message
  await saveMessage(conversationId, 'user', message)

  // Get conversation context
  const conversationHistory = await getConversationHistory(conversationId)
  const contactContext = await getContactContext(context.contactId)

  // Analyze message intent
  const intent = await analyzeChatIntent(message, conversationHistory)

  // Generate contextual response
  const response = await craftContextualResponse(message, intent, conversationHistory, contactContext, context)

  return {
    content: response.content,
    suggestions: response.suggestions,
    actions: response.actions,
    metadata: {
      intent: intent.type,
      confidence: intent.confidence,
      responseType: response.type,
      generatedAt: new Date().toISOString()
    }
  }
}

async function analyzeChatIntent(message: string, history: any[]) {
  const lowerMessage = message.toLowerCase()

  // Define intent patterns
  const intents = {
    question: {
      patterns: ['what', 'how', 'when', 'where', 'why', 'who', '?'],
      responses: ['I understand you have a question. Let me help you with that.']
    },
    request: {
      patterns: ['please', 'can you', 'would you', 'need', 'want', 'help'],
      responses: ['I\'d be happy to help you with that request.']
    },
    information: {
      patterns: ['tell me', 'show me', 'find', 'search', 'look for'],
      responses: ['I\'ll find that information for you.']
    },
    action: {
      patterns: ['create', 'update', 'delete', 'send', 'schedule', 'book'],
      responses: ['I\'ll take care of that action for you.']
    },
    greeting: {
      patterns: ['hello', 'hi', 'hey', 'good morning', 'good afternoon'],
      responses: ['Hello! How can I assist you today?']
    },
    gratitude: {
      patterns: ['thank', 'thanks', 'appreciate', 'grateful'],
      responses: ['You\'re welcome! Is there anything else I can help you with?']
    }
  }

  // Check for intent matches
  for (const [intentType, intentData] of Object.entries(intents)) {
    for (const pattern of intentData.patterns) {
      if (lowerMessage.includes(pattern)) {
        return {
          type: intentType,
          confidence: 0.8,
          patterns: [pattern]
        }
      }
    }
  }

  // Check conversation history for context
  if (history.length > 0) {
    const lastMessage = history[history.length - 1]
    if (lastMessage.role === 'assistant') {
      return {
        type: 'follow_up',
        confidence: 0.6,
        context: 'continuing_conversation'
      }
    }
  }

  return {
    type: 'general',
    confidence: 0.5,
    patterns: []
  }
}

async function craftContextualResponse(message: string, intent: any, history: any[], contactContext: any, context: any) {
  let response = {
    content: '',
    suggestions: [],
    actions: [],
    type: 'text'
  }

  switch (intent.type) {
    case 'question':
      response = await handleQuestion(message, contactContext, context)
      break
    case 'request':
      response = await handleRequest(message, contactContext, context)
      break
    case 'information':
      response = await handleInformationRequest(message, contactContext, context)
      break
    case 'action':
      response = await handleActionRequest(message, contactContext, context)
      break
    case 'greeting':
      response = await handleGreeting(message, contactContext, context)
      break
    case 'gratitude':
      response = await handleGratitude(message, contactContext, context)
      break
    default:
      response = await handleGeneralMessage(message, contactContext, context)
  }

  return response
}

async function handleQuestion(message: string, contactContext: any, context: any) {
  const contactName = contactContext?.name || 'the contact'

  return {
    content: `I'd be happy to help answer your question about ${contactName}. Let me gather the relevant information for you.`,
    suggestions: [
      'Show contact details',
      'View recent activity',
      'Check related documents'
    ],
    actions: ['fetch_contact_details', 'get_recent_activity'],
    type: 'question_response'
  }
}

async function handleRequest(message: string, contactContext: any, context: any) {
  return {
    content: 'I understand your request. Let me assist you with that.',
    suggestions: [
      'Create a task',
      'Schedule a follow-up',
      'Send an email'
    ],
    actions: ['create_task', 'schedule_followup'],
    type: 'request_response'
  }
}

async function handleInformationRequest(message: string, contactContext: any, context: any) {
  return {
    content: 'I\'ll search for that information and provide you with the relevant details.',
    suggestions: [
      'Search contacts',
      'Find documents',
      'Check recent activity'
    ],
    actions: ['search_contacts', 'search_documents'],
    type: 'information_response'
  }
}

async function handleActionRequest(message: string, contactContext: any, context: any) {
  return {
    content: 'I\'ll help you complete that action. What specific details do you need?',
    suggestions: [
      'Update contact info',
      'Send email',
      'Schedule meeting'
    ],
    actions: ['update_contact', 'send_email', 'schedule_meeting'],
    type: 'action_response'
  }
}

async function handleGreeting(message: string, contactContext: any, context: any) {
  const contactName = contactContext?.name || 'there'
  const timeOfDay = getTimeOfDay()

  return {
    content: `Hello ${contactName}! Good ${timeOfDay}. How can I assist you today?`,
    suggestions: [
      'View contact details',
      'Check recent activity',
      'Create a task'
    ],
    actions: ['show_dashboard', 'view_recent_activity'],
    type: 'greeting_response'
  }
}

async function handleGratitude(message: string, contactContext: any, context: any) {
  return {
    content: 'You\'re very welcome! I\'m glad I could help. Is there anything else you need assistance with?',
    suggestions: [
      'Ask another question',
      'View more details',
      'Create a follow-up task'
    ],
    actions: ['ask_question', 'view_more_details'],
    type: 'gratitude_response'
  }
}

async function handleGeneralMessage(message: string, contactContext: any, context: any) {
  return {
    content: 'I understand. How else can I help you with this contact or your work today?',
    suggestions: [
      'View contact details',
      'Check activity history',
      'Create a task or note'
    ],
    actions: ['view_details', 'check_history', 'create_note'],
    type: 'general_response'
  }
}

function getTimeOfDay(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'morning'
  if (hour < 17) return 'afternoon'
  return 'evening'
}

async function getConversationHistory(conversationId: string, supabaseClient?: any) {
  // In production, this would fetch from database
  return []
}

async function getContactContext(contactId: string) {
  // In production, this would fetch contact details
  return {
    name: 'Contact',
    company: 'Company',
    lastContact: new Date().toISOString()
  }
}

async function saveMessage(conversationId: string, role: string, content: string, supabaseClient?: any) {
  // In production, this would save to database
  console.log(`Saving ${role} message to conversation ${conversationId}: ${content}`)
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
  console.error('[streaming-chat] AI call failed:', message)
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

const RESPONSES_URL = 'https://api.openai.com/v1/responses'

// Mirrors the "default" tier of ../_shared/responses.ts (that module does not export its tier table
// or a streaming helper). Chat uses low reasoning effort for latency.
const CHAT_MODEL = Deno.env.get('SMARTCRM_MODEL') || 'gpt-6.2-astra'
const CHAT_EFFORT = 'low'
const CHAT_OUTPUT_TOKENS = 1200
const REASONING_HEADROOM = 8000

const ALLOWED_ACTIONS = [
  'create_task', 'schedule_followup', 'send_email', 'schedule_meeting',
  'update_contact', 'add_note', 'view_contact_details', 'view_recent_activity',
]

const CHAT_SCHEMA = {
  type: 'object',
  properties: {
    content: { type: 'string', description: 'The assistant reply shown to the user.' },
    suggestions: { type: 'array', items: { type: 'string' }, description: 'Up to 3 short follow-up prompts the user could click.' },
    actions: {
      type: 'array',
      items: { type: 'string', enum: ALLOWED_ACTIONS },
      description: 'Actions the user could take next. These are proposals only; nothing has been executed.',
    },
    intent: { type: 'string', enum: ['question', 'request', 'information', 'action', 'greeting', 'gratitude', 'follow_up', 'general'] },
    confidence: { type: 'integer', description: '0-100. Lower when the answer depends on data that was not available.' },
  },
  required: ['content', 'suggestions', 'actions', 'intent', 'confidence'],
}

function sanitizeHistory(raw: any): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
}

function slimRecord(row: any): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row ?? {})) {
    if (value === null || value === undefined || value === '') continue
    if (/embedding|password|token|secret/i.test(key)) continue
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    if (text.length > 1500) {
      out[key] = text.slice(0, 1500) + '...[truncated]'
    } else {
      out[key] = value
    }
  }
  return out
}

/** Loads the contact the chat is about (RLS applies: the client carries the caller's JWT). */
async function loadChatContext(supabaseClient: any, contactId: unknown) {
  if (!contactId || typeof contactId !== 'string') return { requested: false }
  try {
    const { data: contact, error } = await supabaseClient
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .maybeSingle()
    if (error) throw error
    if (!contact) return { requested: true, found: false }

    const [events, notes] = await Promise.all([
      supabaseClient
        .from('contact_journey_events')
        .select('event_type, title, description, status, event_timestamp, channel, sentiment')
        .eq('contact_id', contactId)
        .order('event_timestamp', { ascending: false })
        .limit(10),
      supabaseClient
        .from('notes')
        .select('content, note_type, created_at')
        .eq('contact_id', contactId)
        .order('created_at', { ascending: false })
        .limit(5),
    ])

    return {
      requested: true,
      found: true,
      contact: slimRecord(contact),
      recentEvents: events.data ?? [],
      notes: (notes.data ?? []).map((n: any) => ({ ...n, content: String(n.content ?? '').slice(0, 500) })),
    }
  } catch (err) {
    console.error('[streaming-chat] failed to load contact context:', err instanceof Error ? err.message : err)
    return { requested: true, found: false, loadError: true }
  }
}

function buildChatInstructions(crm: any, context: any): string {
  const lines = [
    'You are the in-app assistant of SmartCRM, a CRM for solopreneurs. Be concise, practical and friendly.',
    'Answer ONLY from the CRM data below, the conversation so far and general sales know-how. Never invent contact details, interactions, deal values, dates, emails or results.',
    'If the user asks about something that is not in the data, say you do not have it and suggest how to get it.',
    'You cannot execute actions (send email, create tasks, book meetings, edit records). You may propose them; never claim they were done.',
    `Today's date is ${todayIso()}.`,
  ]
  if (!crm.requested) {
    lines.push('No contact is selected for this chat, so you have no contact data.')
  } else if (!crm.found) {
    lines.push(crm.loadError
      ? 'A contact was referenced but its data could not be loaded; say so if the user asks about it.'
      : 'A contact was referenced but no matching record is accessible; say so if the user asks about it.')
  } else {
    lines.push(`CRM data for the selected contact (JSON):\n${compact({ contact: crm.contact, recentEvents: crm.recentEvents, notes: crm.notes }, 12000)}`)
  }
  const extra = { page: context?.page, view: context?.view, task: context?.task }
  if (Object.values(extra).some((v) => v !== undefined)) lines.push(`UI context (JSON): ${compact(extra, 1000)}`)
  return lines.join('\n\n')
}

async function generateAiChatResponse(message: string, history: Array<{ role: string; content: string }>, instructions: string, userId: string) {
  const { data: result, model } = await createStructured<any>({
    userId, // BYOK: the caller's own OpenAI key
    tier: 'default',
    instructions: `${instructions}\n\nReturn the reply in "content", up to 3 short follow-up suggestions, and proposed actions from the allowed list.`,
    input: [...history, { role: 'user', content: message.slice(0, 8000) }],
    schema: CHAT_SCHEMA,
    schemaName: 'chat_reply',
    maxOutputTokens: CHAT_OUTPUT_TOKENS,
  })

  return {
    content: result.content,
    suggestions: result.suggestions,
    actions: result.actions,
    metadata: {
      intent: result.intent,
      confidence: result.confidence / 100,
      responseType: `${result.intent}_response`,
      model,
      generatedAt: new Date().toISOString(),
    },
  }
}

/**
 * Streams a reply using the Responses API (stream: true) and relays `response.output_text.delta`
 * events in the wire format this function has always used:
 *   data: {"type":"chunk","content":"...","done":false}
 *   data: {"type":"done","content":"","done":true,"metadata":{...}}
 *   data: {"type":"error","content":"...","done":true}
 */
async function streamAiChat(message: string, history: Array<{ role: string; content: string }>, instructions: string, userId: string) {
  // BYOK: the caller's own OpenAI key (throws NO_API_KEY -> HTTP 402 via handleError)
  const apiKey = await resolveOpenAiKey({ userId })

  const abort = new AbortController()
  let upstream: Response
  try {
    upstream = await fetch(RESPONSES_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: abort.signal,
      body: JSON.stringify({
        model: CHAT_MODEL,
        instructions,
        input: [...history, { role: 'user', content: message.slice(0, 8000) }],
        reasoning: { effort: CHAT_EFFORT },
        max_output_tokens: CHAT_OUTPUT_TOKENS + REASONING_HEADROOM,
        store: false,
        stream: true,
      }),
    })
  } catch (err) {
    return aiFailure(err)
  }

  if (!upstream.ok) await failFromResponse(upstream, userId) // 401 -> INVALID_API_KEY, quota -> PROVIDER_QUOTA (402), else 502
  if (!upstream.body) return aiFailure(new Error('OpenAI returned no response body'))

  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const send = (controller: ReadableStreamDefaultController, payload: unknown) =>
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))

  const body = new ReadableStream({
    async start(controller) {
      const reader = upstream.body!.getReader()
      let buffer = ''
      let responseId: string | undefined
      let model: string | undefined
      let finished = false
      let emitted = false

      const handleBlock = (block: string) => {
        const dataLines = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())
        if (dataLines.length === 0) return
        const raw = dataLines.join('\n')
        if (raw === '[DONE]') return
        let event: any
        try {
          event = JSON.parse(raw)
        } catch {
          return
        }
        switch (event.type) {
          case 'response.output_text.delta':
            if (typeof event.delta === 'string' && event.delta) {
              emitted = true
              send(controller, { type: 'chunk', content: event.delta, done: false })
            }
            break
          case 'response.completed':
            responseId = event.response?.id
            model = event.response?.model
            finished = true
            break
          case 'response.incomplete':
            throw new Error('OpenAI response incomplete (token limit reached)')
          case 'response.failed':
            console.error('[streaming-chat] response.failed:', JSON.stringify(event.response?.error ?? {}).slice(0, 500))
            throw new Error('OpenAI response failed')
          case 'response.refusal.delta':
            throw new Error('The model declined to answer this request')
          case 'error':
            console.error('[streaming-chat] stream error event:', String(event.message ?? '').slice(0, 500))
            throw new Error('OpenAI stream error')
        }
      }

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let idx: number
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 2)
            handleBlock(block)
          }
        }
        if (buffer.trim()) handleBlock(buffer)
        if (!finished && !emitted) throw new Error('OpenAI returned no text output')

        send(controller, {
          type: 'done',
          content: '',
          done: true,
          metadata: {
            responseType: 'ai_text',
            model,
            responseId,
            generatedAt: new Date().toISOString(),
          },
        })
      } catch (err) {
        console.error('[streaming-chat] stream failed:', err instanceof Error ? err.message : err)
        send(controller, { type: 'error', content: 'The AI response failed. Please try again.', done: true })
      } finally {
        controller.close()
      }
    },
    cancel() {
      abort.abort()
    },
  })

  return new Response(body, {
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
}
