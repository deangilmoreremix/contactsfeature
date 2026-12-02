import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { HttpError, capString, consumeQuotaUnlessDemo, handleError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'
import { AiServiceError, failFromResponse, resolveOpenAiKey } from '../_shared/responses.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const requestId = newRequestId()
  try {
    const auth = await requireUser(req)
    const supabaseClient = auth.userClient

    const __body = await readJsonLimited(req, 100_000)

    await consumeQuotaUnlessDemo(auth, __body)

    const { query, searchType, filters, options, demo } = __body

    if (!query || typeof query !== 'string' || !query.trim()) {
      return jsonResponse({ error: 'query is required' }, 400)
    }
    const safeQuery = capString(query, 500)
    const safeFilters = {
      status: capString(filters?.status, 100) || undefined,
      company: capString(filters?.company, 200) || undefined,
    }
    const limitNum = Math.floor(Number(options?.limit))
    const safeOptions = {
      threshold: typeof options?.threshold === 'number' ? Math.min(1, Math.max(0, options.threshold)) : undefined,
      limit: Number.isFinite(limitNum) && limitNum > 0 ? Math.min(MAX_RESULT_LIMIT, limitNum) : 20,
    }

    // DEMO path: legacy keyword/Levenshtein scoring over the (empty) placeholder data sources.
    const results = demo === true
      ? { ...(await performSemanticSearch(safeQuery, searchType, filters, options)), demo: true }
      : await performEmbeddingSearch(supabaseClient, auth.user.id, safeQuery, searchType, safeFilters, safeOptions)

    return jsonResponse(results, 200)
  } catch (error) {
    return handleError(error, requestId, 'semantic-search', req)
  }
}))

// ---------------------------------------------------------------------------
// REAL path: OpenAI Embeddings + cosine similarity over the caller's own CRM rows (RLS applies).
// ---------------------------------------------------------------------------

const EMBEDDING_MODEL = Deno.env.get('SMARTCRM_EMBEDDING_MODEL') || 'text-embedding-3-small'
const MAX_ITEMS_PER_TYPE = 100
const MAX_TOTAL_ROWS = 200 // rows embedded per request (cost bound)
const MAX_RESULT_LIMIT = 50
const MAX_TEXT_CHARS = 1500
const EMBED_BATCH = 128

// Simple per-isolate cache so repeat searches do not re-embed unchanged rows.
const embeddingCache = new Map<string, number[]>()
const EMBEDDING_CACHE_LIMIT = 5000

async function embedTexts(texts: string[], userId: string): Promise<number[][]> {
  // BYOK: embeddings are billed to the caller's own OpenAI key (NO_API_KEY -> HTTP 402 via handleError)
  const apiKey = await resolveOpenAiKey({ userId })

  const keyOf = (t: string) => `${EMBEDDING_MODEL}:${t}`
  const missing = Array.from(new Set(texts.filter((t) => !embeddingCache.has(keyOf(t)))))

  for (let i = 0; i < missing.length; i += EMBED_BATCH) {
    const batch = missing.slice(i, i + EMBED_BATCH)
    const res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBEDDING_MODEL, input: batch }),
    })
    if (!res.ok) await failFromResponse(res, userId) // 401 -> INVALID_API_KEY, quota -> PROVIDER_QUOTA, else AiServiceError
    const json = await res.json()
    const data: Array<{ index: number; embedding: number[] }> = json.data ?? []
    if (data.length !== batch.length) throw new AiServiceError('embeddings_bad_count')
    for (const d of data) {
      if (embeddingCache.size >= EMBEDDING_CACHE_LIMIT) {
        const oldest = embeddingCache.keys().next().value
        if (oldest !== undefined) embeddingCache.delete(oldest)
      }
      embeddingCache.set(keyOf(batch[d.index]), d.embedding)
    }
  }

  return texts.map((t) => embeddingCache.get(keyOf(t)) as number[])
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb))
}

type Kind = 'contact' | 'company' | 'conversation' | 'document'

interface Corpus {
  kind: Kind
  items: any[]
}

const contactName = (c: any) => c.name || [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || 'Unknown'

function textOf(kind: Kind, item: any): string {
  const parts: any[] = kind === 'contact'
    ? [contactName(item), item.title, item.company, item.industry, item.email, item.status, item.tags, item.notes, item.last_message]
    : kind === 'company'
      ? [item.name, item.industry, item.description]
      : kind === 'conversation'
        ? [item.subject, item.channel, item.contactName, item.content]
        : [item.title, item.type, item.excerpt, item.tags]
  return parts
    .filter((p) => p !== null && p !== undefined && p !== '')
    .map((p) => (Array.isArray(p) ? p.join(', ') : String(p)))
    .join('\n')
    .slice(0, MAX_TEXT_CHARS)
}

async function loadCorpora(supabase: any, userId: string, wanted: Kind[], filters: any, warnings: string[]): Promise<Corpus[]> {
  let contacts: any[] = []

  {
    // Explicit ownership scope in addition to RLS.
    let q = supabase.from('contacts').select('*').eq('user_id', userId).limit(MAX_ITEMS_PER_TYPE)
    if (filters.status) q = q.eq('status', filters.status)
    if (filters.company) q = q.eq('company', filters.company)
    const { data, error } = await q
    if (error) { console.error('semantic-search contacts query failed:', error); warnings.push('contacts unavailable') }
    else contacts = data ?? []
  }
  const contactById = new Map(contacts.map((c) => [c.id, c]))
  const ownedIds = contacts.map((c) => c.id)
  // emails / notes / files are only read for the caller's own (loaded) contacts.
  const skipChildren = ownedIds.length === 0

  const corpora: Corpus[] = []
  for (const kind of wanted) {
    if (kind === 'contact') {
      corpora.push({ kind, items: contacts })
    } else if (kind === 'company') {
      // There is no companies table: derive companies from contacts.
      const byCompany = new Map<string, any>()
      for (const c of contacts) {
        const name = typeof c.company === 'string' ? c.company.trim() : ''
        if (!name) continue
        const key = name.toLowerCase()
        const entry = byCompany.get(key) ?? { id: `company:${key}`, name, industry: c.industry ?? null, contacts: [] as string[] }
        entry.contacts.push(contactName(c))
        if (!entry.industry && c.industry) entry.industry = c.industry
        byCompany.set(key, entry)
      }
      corpora.push({
        kind,
        items: Array.from(byCompany.values()).map((e) => ({
          ...e,
          description: `Contacts: ${e.contacts.slice(0, 10).join(', ')}`,
        })),
      })
    } else if (kind === 'conversation') {
      const items: any[] = []
      const { data: emails, error: emailErr } = skipChildren ? { data: [], error: null } : await supabase
        .from('emails')
        .select('id, contact_id, subject, body_text, sent_at, is_inbound, from_email, to_email')
        .in('contact_id', ownedIds)
        .order('sent_at', { ascending: false })
        .limit(MAX_ITEMS_PER_TYPE)
      if (emailErr) { console.error('semantic-search emails query failed:', emailErr); warnings.push('emails unavailable') }
      for (const e of emails ?? []) {
        items.push({
          id: e.id,
          subject: e.subject,
          contactId: e.contact_id,
          contactName: contactName(contactById.get(e.contact_id) ?? { email: e.is_inbound ? e.from_email : e.to_email }),
          date: e.sent_at,
          channel: 'email',
          content: e.body_text || '',
          snippet: (e.body_text || '').slice(0, 200),
          sentiment: undefined,
        })
      }
      const { data: notes, error: noteErr } = skipChildren ? { data: [], error: null } : await supabase
        .from('notes')
        .select('id, contact_id, content, note_type, created_at')
        .in('contact_id', ownedIds)
        .order('created_at', { ascending: false })
        .limit(MAX_ITEMS_PER_TYPE)
      if (noteErr) { console.error('semantic-search notes query failed:', noteErr); warnings.push('notes unavailable') }
      for (const n of notes ?? []) {
        items.push({
          id: n.id,
          subject: `Note (${n.note_type || 'general'})`,
          contactId: n.contact_id,
          contactName: contactName(contactById.get(n.contact_id) ?? {}),
          date: n.created_at,
          channel: 'note',
          content: n.content || '',
          snippet: (n.content || '').slice(0, 200),
        })
      }
      corpora.push({ kind, items })
    } else {
      const { data, error } = skipChildren ? { data: [], error: null } : await supabase
        .from('contact_files')
        .select('id, file_name, file_type, file_size, description, tags, created_at, public_url')
        .in('contact_id', ownedIds)
        .order('created_at', { ascending: false })
        .limit(MAX_ITEMS_PER_TYPE)
      if (error) { console.error('semantic-search contact_files query failed:', error); warnings.push('contact_files unavailable') }
      corpora.push({
        kind,
        items: (data ?? []).map((d: any) => ({
          id: d.id,
          title: d.file_name,
          type: d.file_type,
          size: d.file_size,
          createdAt: d.created_at,
          excerpt: d.description || '',
          content: d.description || '',
          tags: d.tags,
          author: undefined,
          url: d.public_url,
        })),
      })
    }
  }
  return corpora
}

function toResult(kind: Kind, item: any, score: number, query: string) {
  const highlightSource = { ...item, name: item.name ?? item.title, title: item.title ?? item.subject, content: item.content ?? item.notes ?? '', description: item.description }
  const highlights = findHighlights(query, highlightSource)
  if (kind === 'contact') {
    return {
      id: item.id, type: 'contact', title: contactName(item),
      subtitle: item.company || item.email, content: item.notes || '', score, highlights,
      metadata: { email: item.email, phone: item.phone, company: item.company, lastContact: item.lastContactedAt ?? item.lastConnected ?? null },
    }
  }
  if (kind === 'company') {
    return {
      id: item.id, type: 'company', title: item.name,
      subtitle: `${item.industry || 'Unknown Industry'} • ${item.size || 'Unknown Size'}`,
      content: item.description || '', score, highlights,
      metadata: { website: item.website, location: item.location, industry: item.industry, size: item.size },
    }
  }
  if (kind === 'conversation') {
    return {
      id: item.id, type: 'conversation', title: item.subject || 'Conversation',
      subtitle: `with ${item.contactName} • ${formatDate(item.date)}`,
      content: item.content || item.snippet || '', score, highlights,
      metadata: { contactId: item.contactId, contactName: item.contactName, date: item.date, channel: item.channel, sentiment: item.sentiment },
    }
  }
  return {
    id: item.id, type: 'document', title: item.title,
    subtitle: `${item.type} • ${formatDate(item.createdAt)}`,
    content: item.content || item.excerpt || '', score, highlights,
    metadata: { type: item.type, size: item.size, createdAt: item.createdAt, author: item.author, url: item.url },
  }
}

async function performEmbeddingSearch(supabase: any, userId: string, query: string, searchType: string | undefined, filters: any, options: any) {
  const startTime = Date.now()
  const kinds: Record<string, Kind[]> = {
    contacts: ['contact'],
    companies: ['company'],
    conversations: ['conversation'],
    documents: ['document'],
  }
  const wanted: Kind[] = kinds[searchType ?? ''] ?? ['contact', 'company', 'conversation', 'document']
  const universal = wanted.length > 1
  const warnings: string[] = []

  const corpora = await loadCorpora(supabase, userId, wanted, filters, warnings)

  // Embed the query together with every row text in as few API calls as possible.
  const rows: Array<{ kind: Kind; item: any; text: string }> = []
  for (const c of corpora) for (const item of c.items) {
    const text = textOf(c.kind, item)
    if (text.trim() && rows.length < MAX_TOTAL_ROWS) rows.push({ kind: c.kind, item, text })
  }

  let scored: Array<{ kind: Kind; item: any; score: number }> = []
  let embedded = false
  if (rows.length > 0) {
    const vectors = await embedTexts([query, ...rows.map((r) => r.text)], userId)
    embedded = true
    const qv = vectors[0]
    scored = rows.map((r, i) => ({ kind: r.kind, item: r.item, score: Math.max(0, Math.min(1, cosine(qv, vectors[i + 1]))) }))
  }

  const threshold = typeof options.threshold === 'number' ? options.threshold : 0.25
  const limit = Math.min(MAX_RESULT_LIMIT, options.limit || 20)
  const perTypeCap = universal ? 5 : limit

  const results: any[] = []
  for (const kind of wanted) {
    scored
      .filter((s) => s.kind === kind && s.score > threshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, perTypeCap)
      .forEach((s) => results.push(toResult(kind, s.item, Math.round(s.score * 1000) / 1000, query)))
  }
  results.sort((a, b) => b.score - a.score)
  const top = results.slice(0, limit)

  return {
    query,
    searchType,
    totalResults: top.length,
    results: top,
    facets: generateFacets(top),
    suggestions: generateSuggestions(query, top),
    executionTime: Date.now() - startTime,
    searchedAt: new Date().toISOString(),
    searchMode: 'embeddings',
    model: EMBEDDING_MODEL,
    corpusSize: rows.length,
    ...(embedded ? {} : { note: 'No searchable records were found for this account' }),
    ...(warnings.length ? { warnings } : {}),
  }
}

async function performSemanticSearch(query: string, searchType: string, filters: any = {}, options: any = {}) {
  const searchResults = {
    query,
    searchType,
    totalResults: 0,
    results: [],
    facets: {},
    suggestions: [],
    executionTime: 0,
    searchedAt: new Date().toISOString()
  }

  const startTime = Date.now()

  switch (searchType) {
    case 'contacts':
      searchResults.results = await searchContacts(query, filters, options)
      break
    case 'companies':
      searchResults.results = await searchCompanies(query, filters, options)
      break
    case 'conversations':
      searchResults.results = await searchConversations(query, filters, options)
      break
    case 'documents':
      searchResults.results = await searchDocuments(query, filters, options)
      break
    case 'universal':
      searchResults.results = await universalSearch(query, filters, options)
      break
    default:
      searchResults.results = await generalSearch(query, filters, options)
  }

  searchResults.totalResults = searchResults.results.length
  searchResults.facets = generateFacets(searchResults.results)
  searchResults.suggestions = generateSuggestions(query, searchResults.results)
  searchResults.executionTime = Date.now() - startTime

  return searchResults
}

async function searchContacts(query: string, filters: any, options: any) {
  // In a real implementation, this would use vector similarity search
  // For now, we'll simulate semantic search with keyword matching and scoring

  const contacts = await getAllContacts(filters)
  const results = []

  for (const contact of contacts) {
    const score = calculateSemanticSimilarity(query, contact)
    if (score > (options.threshold || 0.3)) {
      results.push({
        id: contact.id,
        type: 'contact',
        title: contact.name,
        subtitle: contact.company || contact.email,
        content: contact.notes || '',
        score,
        highlights: findHighlights(query, contact),
        metadata: {
          email: contact.email,
          phone: contact.phone,
          company: contact.company,
          lastContact: contact.lastContactedAt
        }
      })
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, options.limit || 20)
}

async function searchCompanies(query: string, filters: any, options: any) {
  const companies = await getAllCompanies(filters)
  const results = []

  for (const company of companies) {
    const score = calculateSemanticSimilarity(query, company)
    if (score > (options.threshold || 0.3)) {
      results.push({
        id: company.id,
        type: 'company',
        title: company.name,
        subtitle: `${company.industry || 'Unknown Industry'} • ${company.size || 'Unknown Size'}`,
        content: company.description || '',
        score,
        highlights: findHighlights(query, company),
        metadata: {
          website: company.website,
          location: company.location,
          industry: company.industry,
          size: company.size
        }
      })
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, options.limit || 20)
}

async function searchConversations(query: string, filters: any, options: any) {
  const conversations = await getAllConversations(filters)
  const results = []

  for (const conversation of conversations) {
    const score = calculateSemanticSimilarity(query, conversation)
    if (score > (options.threshold || 0.3)) {
      results.push({
        id: conversation.id,
        type: 'conversation',
        title: conversation.subject || 'Conversation',
        subtitle: `with ${conversation.contactName} • ${formatDate(conversation.date)}`,
        content: conversation.content || conversation.snippet || '',
        score,
        highlights: findHighlights(query, conversation),
        metadata: {
          contactId: conversation.contactId,
          contactName: conversation.contactName,
          date: conversation.date,
          channel: conversation.channel,
          sentiment: conversation.sentiment
        }
      })
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, options.limit || 20)
}

async function searchDocuments(query: string, filters: any, options: any) {
  const documents = await getAllDocuments(filters)
  const results = []

  for (const document of documents) {
    const score = calculateSemanticSimilarity(query, document)
    if (score > (options.threshold || 0.3)) {
      results.push({
        id: document.id,
        type: 'document',
        title: document.title,
        subtitle: `${document.type} • ${formatDate(document.createdAt)}`,
        content: document.content || document.excerpt || '',
        score,
        highlights: findHighlights(query, document),
        metadata: {
          type: document.type,
          size: document.size,
          createdAt: document.createdAt,
          author: document.author
        }
      })
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, options.limit || 20)
}

async function universalSearch(query: string, filters: any, options: any) {
  const [contacts, companies, conversations, documents] = await Promise.all([
    searchContacts(query, filters, { ...options, limit: 5 }),
    searchCompanies(query, filters, { ...options, limit: 5 }),
    searchConversations(query, filters, { ...options, limit: 5 }),
    searchDocuments(query, filters, { ...options, limit: 5 })
  ])

  return [...contacts, ...companies, ...conversations, ...documents]
    .sort((a, b) => b.score - a.score)
    .slice(0, options.limit || 20)
}

async function generalSearch(query: string, filters: any, options: any) {
  // Fallback to universal search
  return await universalSearch(query, filters, options)
}

function calculateSemanticSimilarity(query: string, item: any): number {
  // Simple semantic similarity calculation
  // In production, this would use embeddings and vector similarity

  const queryWords = query.toLowerCase().split(/\s+/)
  const searchableText = getSearchableText(item).toLowerCase()

  let score = 0
  let matches = 0

  // Exact phrase match gets highest score
  if (searchableText.includes(query.toLowerCase())) {
    score += 1.0
    matches++
  }

  // Individual word matches
  for (const word of queryWords) {
    if (word.length > 2) { // Ignore very short words
      const regex = new RegExp(`\\b${word}\\b`, 'i')
      if (regex.test(searchableText)) {
        score += 0.5
        matches++
      }
    }
  }

  // Fuzzy matching for typos
  for (const word of queryWords) {
    if (word.length > 4) {
      const fuzzyMatches = findFuzzyMatches(word, searchableText)
      if (fuzzyMatches.length > 0) {
        score += 0.3
        matches++
      }
    }
  }

  // Boost score for matches in important fields
  if (item.name && queryWords.some(word => item.name.toLowerCase().includes(word))) {
    score += 0.2
  }

  if (item.title && queryWords.some(word => item.title.toLowerCase().includes(word))) {
    score += 0.2
  }

  // Normalize score
  return Math.min(1.0, score)
}

function getSearchableText(item: any): string {
  const fields = ['name', 'title', 'content', 'description', 'notes', 'company', 'email', 'tags']
  const textParts = []

  for (const field of fields) {
    if (item[field]) {
      textParts.push(String(item[field]))
    }
  }

  return textParts.join(' ')
}

function findHighlights(query: string, item: any): any[] {
  const highlights = []
  const searchableText = getSearchableText(item)
  const queryWords = query.toLowerCase().split(/\s+/)

  for (const word of queryWords) {
    const index = searchableText.toLowerCase().indexOf(word)
    if (index !== -1) {
      highlights.push({
        text: searchableText.substr(Math.max(0, index - 20), 40),
        start: Math.max(0, index - 20),
        end: Math.min(searchableText.length, index + word.length + 20)
      })
    }
  }

  return highlights
}

function findFuzzyMatches(word: string, text: string): string[] {
  const matches = []
  const words = text.split(/\s+/)

  for (const textWord of words) {
    if (calculateLevenshteinDistance(word, textWord) <= 2) {
      matches.push(textWord)
    }
  }

  return matches
}

function calculateLevenshteinDistance(str1: string, str2: string): number {
  const matrix = []

  for (let i = 0; i <= str2.length; i++) {
    matrix[i] = [i]
  }

  for (let j = 0; j <= str1.length; j++) {
    matrix[0][j] = j
  }

  for (let i = 1; i <= str2.length; i++) {
    for (let j = 1; j <= str1.length; j++) {
      if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1]
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        )
      }
    }
  }

  return matrix[str2.length][str1.length]
}

function generateFacets(results: any[]): any {
  const facets = {
    types: {},
    dates: {},
    scores: { high: 0, medium: 0, low: 0 }
  }

  for (const result of results) {
    // Type facet
    facets.types[result.type] = (facets.types[result.type] || 0) + 1

    // Score facet
    if (result.score > 0.7) facets.scores.high++
    else if (result.score > 0.4) facets.scores.medium++
    else facets.scores.low++

    // Date facet (if available)
    if (result.metadata?.createdAt || result.metadata?.date) {
      const date = new Date(result.metadata.createdAt || result.metadata.date)
      const month = date.toISOString().substring(0, 7) // YYYY-MM
      facets.dates[month] = (facets.dates[month] || 0) + 1
    }
  }

  return facets
}

function generateSuggestions(query: string, results: any[]): string[] {
  const suggestions = []

  if (results.length === 0) {
    suggestions.push('Try using different keywords')
    suggestions.push('Check spelling')
    suggestions.push('Use broader search terms')
  } else if (results.length < 5) {
    suggestions.push('Try using synonyms')
    suggestions.push('Use more specific terms')
  }

  // Add related terms based on successful results
  if (results.length > 0) {
    const topResult = results[0]
    if (topResult.type === 'contact') {
      suggestions.push('Search for related companies')
      suggestions.push('Look for conversation history')
    } else if (topResult.type === 'company') {
      suggestions.push('Find contacts at this company')
      suggestions.push('Search for related documents')
    }
  }

  return suggestions
}

function formatDate(dateString: string): string {
  try {
    return new Date(dateString).toLocaleDateString()
  } catch {
    return 'Unknown date'
  }
}

// Placeholder functions for data retrieval
async function getAllContacts(filters: any): Promise<any[]> {
  // In production, this would query the database
  return []
}

async function getAllCompanies(filters: any): Promise<any[]> {
  // In production, this would query the database
  return []
}

async function getAllConversations(filters: any): Promise<any[]> {
  // In production, this would query the database
  return []
}

async function getAllDocuments(filters: any): Promise<any[]> {
  // In production, this would query the database
  return []
}