import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { HttpError, UUID_RE, capArray, capString, consumeQuota, handleError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'
import type { AuthContext } from '../_shared/auth.ts'
import { keyForRequest } from '../_shared/userKeys.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

type Client = ReturnType<typeof createClient>

const MAX_ITEMS = 25
const MAX_CONCURRENCY = 3
const AI_OPERATIONS = new Set(['enrich', 'score', 'categorize', 'qualify', 'email'])

/** Per-item error whose message is safe to return (validation text or a downstream function's sanitized error). */
class ItemError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ItemError'
  }
}

/** Never return raw upstream / database error text to the client. */
function safeMessage(error: unknown): string {
  if (error instanceof ItemError) return error.message
  console.error('[smart-bulk] item failed:', error)
  return 'Operation failed'
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

const ANALYSIS_TO_OPERATION: Record<string, string> = {
  contact_scoring: 'score',
  contact_enrichment: 'enrich',
  categorization: 'categorize',
  tagging: 'categorize',
  lead_qualification: 'qualify',
}

serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const requestId = newRequestId()
  try {
    const auth = await requireUser(req)
    const supabaseClient = auth.userClient

    const __body = await readJsonLimited(req, 500_000)


    const body = __body
    // Accept { contacts, operation, options } and the hook shape { contacts: [{contactId, contact}], analysisType, urgency, ... }
    const operation: string = body.operation ?? ANALYSIS_TO_OPERATION[body.analysisType] ?? ''
    const options = { ...(body.options ?? {}), demo: body.demo === true || body.options?.demo === true }
    const rawContacts: any[] = Array.isArray(body.contacts) ? body.contacts : []
    if (rawContacts.length > MAX_ITEMS) {
      throw new HttpError(400, `At most ${MAX_ITEMS} contacts are allowed per request`)
    }
    // Unwrap hook items; keep id so results can be correlated.
    const contacts = rawContacts.map((c) =>
      c && typeof c === 'object' && c.contact && typeof c.contact === 'object'
        ? { id: c.contactId ?? c.contact.id, ...c.contact }
        : c
    )

    if (!operation) {
      return jsonResponse({ error: 'operation (or analysisType) is required' }, 400)
    }
    if (contacts.length === 0) {
      return jsonResponse({ error: 'contacts (non-empty array) is required' }, 400)
    }

    // Child functions charge their own quota; the wrapper charges one unit for AI operations (never for demo).
    if (AI_OPERATIONS.has(operation) && options.demo !== true) {
      await consumeQuota(auth)
      // BYOK: fail fast with HTTP 402 (NO_API_KEY) instead of one failed item per contact; child calls resolve the same key.
      await keyForRequest(auth.user.id)
    }

    const result = await performBulkOperation(supabaseClient, auth, contacts, operation, options)

    return jsonResponse(result, 200)
  } catch (error) {
    return handleError(error, requestId, 'smart-bulk', req)
  }
}))

function emptyResults(total: number): any {
  return {
    successful: [] as any[],
    failed: [] as any[],
    summary: { total, successful: 0, failed: 0 },
  }
}

function finish(results: any, demo: boolean) {
  results.summary.successful = results.successful.length
  results.summary.failed = results.failed.length
  if (demo) results.demo = true
  return results
}

/** Run async work over items with bounded concurrency. */
async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]
      await fn(item)
    }
  })
  await Promise.all(workers)
}

/** Extract a readable message from a functions.invoke error (surfaces the downstream JSON error body). */
async function invokeErrorMessage(error: any): Promise<string> {
  try {
    const ctx = error?.context
    if (ctx && typeof ctx.json === 'function') {
      const body = await ctx.json()
      if (body?.error) return String(body.error)
    }
  } catch { /* fall through */ }
  return 'Downstream function failed'
}

async function performBulkOperation(supabase: Client, auth: AuthContext, contacts: any[], operation: string, options: any = {}) {
  switch (operation) {
    case 'enrich':
      return await bulkEnrich(supabase, auth, contacts, options)
    case 'score':
      return await bulkScore(supabase, auth, contacts, options)
    case 'categorize':
      return await bulkCategorize(supabase, auth, contacts, options)
    case 'qualify':
      return await bulkQualify(supabase, auth, contacts, options)
    case 'email':
      return await bulkEmail(supabase, auth, contacts, options)
    case 'tag':
      return await bulkTag(supabase, auth, contacts, options)
    case 'delete':
      return await bulkDelete(supabase, auth, contacts, options)
    default:
      throw new HttpError(400, 'Unknown bulk operation')
  }
}

async function bulkEnrich(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)

  await mapLimit(contacts, MAX_CONCURRENCY, async (contact) => {
    try {
      const { data: enriched, error } = await supabase.functions.invoke('ai-enrichment', {
        headers: { Authorization: auth.authHeader },
        body: {
          contactData: contact,
          enrichmentType: options.enrichmentType || 'comprehensive',
          demo: options.demo === true,
        },
      })
      if (error) throw new ItemError(await invokeErrorMessage(error))
      if (enriched?.success === false) throw new ItemError('Enrichment failed')

      results.successful.push({
        original: contact,
        enriched,
        processedAt: new Date().toISOString(),
      })
    } catch (error) {
      results.failed.push({
        contact,
        error: safeMessage(error),
        failedAt: new Date().toISOString(),
      })
    }
  })

  return finish(results, options.demo === true)
}

async function bulkScore(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)

  await mapLimit(contacts, MAX_CONCURRENCY, async (contact) => {
    try {
      const { data: score, error } = await supabase.functions.invoke('smart-score', {
        headers: { Authorization: auth.authHeader },
        body: { contactData: contact, scoringCriteria: options.criteria, demo: options.demo === true },
      })
      if (error) throw new ItemError(await invokeErrorMessage(error))

      results.successful.push({
        contact,
        score,
        processedAt: new Date().toISOString(),
      })
    } catch (error) {
      results.failed.push({
        contact,
        error: safeMessage(error),
        failedAt: new Date().toISOString(),
      })
    }
  })

  return finish(results, options.demo === true)
}

async function bulkCategorize(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)

  try {
    const { data: categorized, error } = await supabase.functions.invoke('smart-categorize', {
      headers: { Authorization: auth.authHeader },
      body: { contacts, criteria: options.criteria, demo: options.demo === true },
    })
    if (error) throw new ItemError(await invokeErrorMessage(error))

    results.successful = categorized.categories.hot.concat(
      categorized.categories.warm,
      categorized.categories.cold,
      categorized.categories.unqualified
    )
    for (const f of categorized.failed ?? []) {
      results.failed.push({ contact: f.contact, error: f.error, failedAt: new Date().toISOString() })
    }
  } catch (error) {
    const message = safeMessage(error)
    results.failed = contacts.map((contact) => ({
      contact,
      error: message,
      failedAt: new Date().toISOString(),
    }))
  }

  return finish(results, options.demo === true)
}

async function bulkQualify(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)

  try {
    const { data: qualified, error } = await supabase.functions.invoke('smart-qualify', {
      headers: { Authorization: auth.authHeader },
      body: { leads: contacts, qualificationRules: options.rules ?? options.qualificationRules, demo: options.demo === true },
    })
    if (error) throw new ItemError(await invokeErrorMessage(error))

    results.successful = [
      ...qualified.leads.qualified,
      ...qualified.leads.needsMoreInfo,
      ...qualified.leads.unqualified,
    ]
    for (const f of qualified.failed ?? []) {
      results.failed.push({ contact: f.lead, error: f.error, failedAt: new Date().toISOString() })
    }
  } catch (error) {
    const message = safeMessage(error)
    results.failed = contacts.map((contact) => ({
      contact,
      error: message,
      failedAt: new Date().toISOString(),
    }))
  }

  return finish(results, options.demo === true)
}

async function bulkEmail(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)

  await mapLimit(contacts, MAX_CONCURRENCY, async (contact) => {
    try {
      // email-composer expects { contact, purpose, tone, ... }
      const { data: email, error } = await supabase.functions.invoke('email-composer', {
        headers: { Authorization: auth.authHeader },
        body: {
          contact,
          purpose: options.purpose || options.emailType || 'introduction',
          tone: options.tone,
          length: options.length,
          webResearch: options.context,
        },
      })
      if (error) throw new ItemError(await invokeErrorMessage(error))

      results.successful.push({
        contact,
        email,
        sent: false, // this function only composes; sending is handled by send-email
        processedAt: new Date().toISOString(),
      })
    } catch (error) {
      results.failed.push({
        contact,
        error: safeMessage(error),
        failedAt: new Date().toISOString(),
      })
    }
  })

  return finish(results, options.demo === true)
}

async function bulkTag(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)
  const tags: string[] = capArray<unknown>(options.tags, 20).map((t) => capString(t, 50)).filter(Boolean)

  if (options.demo === true) {
    // DEMO path: no database writes.
    for (const contact of contacts) {
      results.successful.push({ contact, tags, taggedAt: new Date().toISOString() })
    }
    return finish(results, true)
  }
  if (tags.length === 0) throw new HttpError(400, 'options.tags (non-empty array) is required')

  await mapLimit(contacts, 5, async (contact) => {
    try {
      if (typeof contact?.id !== 'string' || !UUID_RE.test(contact.id)) throw new ItemError('Contact id is required to tag')
      const { data: row, error: readError } = await supabase
        .from('contacts').select('tags').eq('id', contact.id).eq('user_id', auth.user.id).maybeSingle()
      if (readError) throw readError
      if (!row) throw new ItemError('Contact not found or not accessible')

      const merged = Array.from(new Set([...(Array.isArray(row.tags) ? row.tags : []), ...tags]))
      const { error: updateError } = await supabase
        .from('contacts').update({ tags: merged }).eq('id', contact.id).eq('user_id', auth.user.id)
      if (updateError) throw updateError

      results.successful.push({ contact, tags: merged, taggedAt: new Date().toISOString() })
    } catch (error) {
      results.failed.push({
        contact,
        error: safeMessage(error),
        failedAt: new Date().toISOString(),
      })
    }
  })

  return finish(results, false)
}

async function bulkDelete(supabase: Client, auth: AuthContext, contacts: any[], options: any) {
  const results = emptyResults(contacts.length)

  if (!options.confirmDelete) {
    throw new HttpError(400, 'Delete operation requires confirmation')
  }

  if (options.demo === true) {
    // DEMO path: nothing is deleted.
    for (const contact of contacts) {
      results.successful.push({ contact, deletedAt: new Date().toISOString() })
    }
    return finish(results, true)
  }

  await mapLimit(contacts, 5, async (contact) => {
    try {
      if (typeof contact?.id !== 'string' || !UUID_RE.test(contact.id)) throw new ItemError('Contact id is required to delete')
      const { data, error } = await supabase
        .from('contacts').delete().eq('id', contact.id).eq('user_id', auth.user.id).select('id')
      if (error) throw error
      if (!data || data.length === 0) throw new ItemError('Contact not found or not accessible')

      results.successful.push({ contact, deletedAt: new Date().toISOString() })
    } catch (error) {
      results.failed.push({
        contact,
        error: safeMessage(error),
        failedAt: new Date().toISOString(),
      })
    }
  })

  return finish(results, false)
}
