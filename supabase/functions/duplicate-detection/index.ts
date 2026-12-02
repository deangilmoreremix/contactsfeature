import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createStructured, UNTRUSTED_DATA_NOTICE } from '../_shared/responses.ts'
import { HttpError, capArray, capString, consumeQuota, consumeQuotaUnlessDemo, handleError, jsonError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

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
    const __body = await readJsonLimited(req, 500_000)
    await consumeQuotaUnlessDemo(auth, __body)
    const { contacts: rawContacts, threshold: rawThreshold, detectionType: rawType, demo } = __body

    if (!Array.isArray(rawContacts)) {
      return jsonResponse({ error: 'contacts (array) is required' }, 400)
    }
    // The pairwise pre-filter is O(n^2): cap the input.
    const contacts = capArray<any>(rawContacts, MAX_CONTACTS).filter((c) => c && typeof c === 'object')
    const threshold = typeof rawThreshold === 'number' && rawThreshold > 0 && rawThreshold <= 1 ? rawThreshold : 0.8
    const detectionType = capString(rawType, 30)

    // DEMO path: heuristic string-similarity only, no API call.
    if (demo === true) {
      const duplicates = await detectDuplicates(contacts, threshold || 0.8, detectionType)
      return jsonResponse({ ...duplicates, model: 'demo', demo: true }, 200)
    }

    return jsonResponse(await detectDuplicatesWithAI(contacts, threshold || 0.8, detectionType), 200)
  } catch (error) {
    return handleError(error, requestId, 'duplicate-detection', req)
  }
}))

const AI_CHUNK = 12
const MAX_AI_GROUPS = 60
const MAX_CONTACTS = 200

const brief = (c: any) => ({
  id: c.id, name: c.name, firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone,
  company: c.company, title: c.title ?? c.jobTitle, createdAt: c.createdAt ?? c.created_at, updatedAt: c.updatedAt ?? c.updated_at,
})

/**
 * Hybrid approach: cheap string similarity proposes candidate groups (at a permissive threshold),
 * then the model adjudicates each candidate using all fields (nicknames, formatting, same-company
 * context) and advises which record to keep. Candidates the model rejects are dropped.
 */
async function detectDuplicatesWithAI(contacts: any[], threshold: number, detectionType: string) {
  const candidateThreshold = Math.min(threshold, 0.6)
  const candidates = await detectDuplicates(contacts, candidateThreshold, detectionType)
  const groups = candidates.groups.slice(0, MAX_AI_GROUPS)
  const skipped = candidates.groups.length - groups.length

  const rejected: any[] = []
  const confirmed: any[] = []
  const recommendations: string[] = []
  let modelUsed = ''

  const instructions = `You are a CRM data-quality analyst deciding whether candidate contact records are the same real person.
For each candidate group you get a master record and a list of possible duplicates (with a string-similarity score from a pre-filter).
- Judge using ALL supplied fields. Same name at the same company with matching/related email or phone is a strong signal; same name alone is weak; different people can share a surname, company or phone (e.g. a switchboard) - do not merge them on that alone.
- Never assume facts not in the records. If evidence is thin, say isDuplicate=false or give low confidence.
- keepRecord: 0 to keep the master, or 1-based position of the duplicate that has the most complete/recent data.
- mergeNotes: one short sentence on which fields to preserve when merging.
- recommendations: up to 5 data-hygiene suggestions grounded in the patterns you saw (empty if none).
${UNTRUSTED_DATA_NOTICE}`

  for (let start = 0; start < groups.length; start += AI_CHUNK) {
    const chunk = groups.slice(start, start + AI_CHUNK)
    const input = JSON.stringify(chunk.map((g, gi) => ({
      groupIndex: gi,
      master: brief(g.master),
      duplicates: g.duplicates.map((d: any, di: number) => ({ dupIndex: di, similarityScore: d.similarity, ...brief(d.contact) })),
    })))

    const { data, model } = await createStructured<{
      results: Array<{
        groupIndex: number
        keepRecord: number
        mergeNotes: string
        duplicates: Array<{ dupIndex: number; isDuplicate: boolean; confidence: number; reasoning: string }>
      }>
      recommendations: string[]
    }>({
      tier: 'default',
      instructions,
      input,
      schemaName: 'duplicate_review',
      maxOutputTokens: 600 + chunk.length * 300,
      schema: {
        type: 'object',
        properties: {
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                groupIndex: { type: 'integer' },
                keepRecord: { type: 'integer' },
                mergeNotes: { type: 'string' },
                duplicates: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      dupIndex: { type: 'integer' },
                      isDuplicate: { type: 'boolean' },
                      confidence: { type: 'number' },
                      reasoning: { type: 'string' },
                    },
                    required: ['dupIndex', 'isDuplicate', 'confidence', 'reasoning'],
                  },
                },
              },
              required: ['groupIndex', 'keepRecord', 'mergeNotes', 'duplicates'],
            },
          },
          recommendations: { type: 'array', items: { type: 'string' } },
        },
        required: ['results', 'recommendations'],
      },
    })
    modelUsed = model
    recommendations.push(...data.recommendations)

    const byGroup = new Map(data.results.map((r) => [r.groupIndex, r]))
    chunk.forEach((group, gi) => {
      const verdict = byGroup.get(gi)
      if (!verdict) {
        rejected.push({ master: group.master, reason: 'Model returned no verdict for this candidate group' })
        return
      }
      const byDup = new Map(verdict.duplicates.map((d) => [d.dupIndex, d]))
      const kept = group.duplicates
        .map((d: any, di: number) => {
          const v = byDup.get(di)
          return v && v.isDuplicate
            ? { ...d, aiConfidence: Math.max(0, Math.min(1, v.confidence)), aiReasoning: v.reasoning }
            : null
        })
        .filter(Boolean)

      if (kept.length === 0) {
        rejected.push({ master: group.master, reason: 'Model judged these records to be different people' })
        return
      }
      const keepIdx = verdict.keepRecord
      confirmed.push({
        ...group,
        duplicates: kept,
        aiConfirmed: true,
        recommendedKeep: keepIdx > 0 && group.duplicates[keepIdx - 1] ? group.duplicates[keepIdx - 1].contact : group.master,
        mergeNotes: verdict.mergeNotes,
      })
    })
  }

  const result: any = {
    groups: confirmed,
    summary: {
      totalContacts: contacts.length,
      duplicateGroups: confirmed.length,
      totalDuplicates: confirmed.reduce((sum, g) => sum + g.duplicates.length, 0),
      uniqueContacts: 0,
    },
    analysis: await analyzeDuplicates(confirmed),
    recommendations: [] as string[],
    model: modelUsed,
    candidatesReviewed: groups.length,
    rejectedCandidates: rejected,
  }
  result.summary.uniqueContacts = contacts.length - result.summary.totalDuplicates
  result.recommendations = Array.from(new Set(recommendations))
  if (confirmed.length > 0) result.recommendations.push(`Merge ${confirmed.length} confirmed duplicate groups to improve data quality`)
  else result.recommendations.push('No duplicates confirmed among the candidates reviewed')
  if (skipped > 0) result.note = `${skipped} additional candidate groups were not reviewed (limit ${MAX_AI_GROUPS} per request); re-run on a smaller batch`

  return result
}

async function detectDuplicates(contacts: any[], threshold: number, detectionType: string) {
  const duplicates: any = {
    groups: [] as any[],
    summary: {
      totalContacts: contacts.length,
      duplicateGroups: 0,
      totalDuplicates: 0,
      uniqueContacts: 0
    },
    analysis: {},
    recommendations: []
  }

  switch (detectionType) {
    case 'email':
      duplicates.groups = await detectEmailDuplicates(contacts, threshold)
      break
    case 'name':
      duplicates.groups = await detectNameDuplicates(contacts, threshold)
      break
    case 'phone':
      duplicates.groups = await detectPhoneDuplicates(contacts, threshold)
      break
    case 'comprehensive':
      duplicates.groups = await detectComprehensiveDuplicates(contacts, threshold)
      break
    default:
      duplicates.groups = await detectComprehensiveDuplicates(contacts, threshold)
  }

  // Calculate summary
  duplicates.summary.duplicateGroups = duplicates.groups.length
  duplicates.summary.totalDuplicates = duplicates.groups.reduce((sum, group) => sum + group.duplicates.length, 0)
  duplicates.summary.uniqueContacts = contacts.length - duplicates.summary.totalDuplicates

  // Generate analysis
  duplicates.analysis = await analyzeDuplicates(duplicates.groups)

  // Generate recommendations
  duplicates.recommendations = await generateDuplicateRecommendations(duplicates.groups)

  return duplicates
}

async function detectEmailDuplicates(contacts: any[], threshold: number) {
  const groups = []
  const processed = new Set()

  for (let i = 0; i < contacts.length; i++) {
    if (processed.has(i)) continue

    const contact = contacts[i]
    if (!contact.email) continue

    const group = {
      master: contact,
      duplicates: [],
      similarity: 1,
      matchReason: 'exact_email_match'
    }

    for (let j = i + 1; j < contacts.length; j++) {
      if (processed.has(j)) continue

      const otherContact = contacts[j]
      if (!otherContact.email) continue

      const similarity = calculateEmailSimilarity(contact.email, otherContact.email)
      if (similarity >= threshold) {
        group.duplicates.push({
          contact: otherContact,
          similarity: similarity,
          matchReason: similarity === 1 ? 'exact_match' : 'similar_email'
        })
        processed.add(j)
      }
    }

    if (group.duplicates.length > 0) {
      groups.push(group)
      processed.add(i)
    }
  }

  return groups
}

async function detectNameDuplicates(contacts: any[], threshold: number) {
  const groups = []
  const processed = new Set()

  for (let i = 0; i < contacts.length; i++) {
    if (processed.has(i)) continue

    const contact = contacts[i]
    const name = contact.name || contact.firstName + ' ' + contact.lastName
    if (!name) continue

    const group = {
      master: contact,
      duplicates: [],
      similarity: 1,
      matchReason: 'exact_name_match'
    }

    for (let j = i + 1; j < contacts.length; j++) {
      if (processed.has(j)) continue

      const otherContact = contacts[j]
      const otherName = otherContact.name || otherContact.firstName + ' ' + otherContact.lastName
      if (!otherName) continue

      const similarity = calculateNameSimilarity(name, otherName)
      if (similarity >= threshold) {
        group.duplicates.push({
          contact: otherContact,
          similarity: similarity,
          matchReason: similarity === 1 ? 'exact_match' : 'similar_name'
        })
        processed.add(j)
      }
    }

    if (group.duplicates.length > 0) {
      groups.push(group)
      processed.add(i)
    }
  }

  return groups
}

async function detectPhoneDuplicates(contacts: any[], threshold: number) {
  const groups = []
  const processed = new Set()

  for (let i = 0; i < contacts.length; i++) {
    if (processed.has(i)) continue

    const contact = contacts[i]
    if (!contact.phone) continue

    const group = {
      master: contact,
      duplicates: [],
      similarity: 1,
      matchReason: 'exact_phone_match'
    }

    for (let j = i + 1; j < contacts.length; j++) {
      if (processed.has(j)) continue

      const otherContact = contacts[j]
      if (!otherContact.phone) continue

      const similarity = calculatePhoneSimilarity(contact.phone, otherContact.phone)
      if (similarity >= threshold) {
        group.duplicates.push({
          contact: otherContact,
          similarity: similarity,
          matchReason: similarity === 1 ? 'exact_match' : 'similar_phone'
        })
        processed.add(j)
      }
    }

    if (group.duplicates.length > 0) {
      groups.push(group)
      processed.add(i)
    }
  }

  return groups
}

async function detectComprehensiveDuplicates(contacts: any[], threshold: number) {
  const groups = []
  const processed = new Set()

  for (let i = 0; i < contacts.length; i++) {
    if (processed.has(i)) continue

    const contact = contacts[i]
    const group = {
      master: contact,
      duplicates: [],
      similarity: 0,
      matchReason: 'multiple_criteria'
    }

    let maxSimilarity = 0

    for (let j = i + 1; j < contacts.length; j++) {
      if (processed.has(j)) continue

      const otherContact = contacts[j]
      const similarity = calculateComprehensiveSimilarity(contact, otherContact)

      if (similarity >= threshold) {
        group.duplicates.push({
          contact: otherContact,
          similarity: similarity,
          matchReason: getMatchReason(contact, otherContact, similarity)
        })
        processed.add(j)
        maxSimilarity = Math.max(maxSimilarity, similarity)
      }
    }

    if (group.duplicates.length > 0) {
      group.similarity = maxSimilarity
      groups.push(group)
      processed.add(i)
    }
  }

  return groups
}

async function analyzeDuplicates(groups: any[]) {
  const analysis = {
    duplicateRate: 0,
    averageGroupSize: 0,
    mostCommonMatchReason: '',
    dataQuality: '',
    recommendations: []
  }

  if (groups.length === 0) {
    analysis.dataQuality = 'excellent'
    analysis.recommendations.push('No duplicates found - data quality is good')
    return analysis
  }

  // Calculate duplicate rate
  const totalContacts = groups.reduce((sum, group) => sum + group.duplicates.length + 1, 0)
  analysis.duplicateRate = (groups.length / totalContacts) * 100

  // Calculate average group size
  const totalDuplicates = groups.reduce((sum, group) => sum + group.duplicates.length, 0)
  analysis.averageGroupSize = totalDuplicates / groups.length

  // Find most common match reason
  const reasons = groups.map(group => group.matchReason)
  analysis.mostCommonMatchReason = reasons.reduce((a, b, i, arr) =>
    arr.filter(v => v === a).length >= arr.filter(v => v === b).length ? a : b
  )

  // Assess data quality
  if (analysis.duplicateRate < 5) {
    analysis.dataQuality = 'good'
  } else if (analysis.duplicateRate < 15) {
    analysis.dataQuality = 'fair'
  } else {
    analysis.dataQuality = 'poor'
  }

  return analysis
}

async function generateDuplicateRecommendations(groups: any[]) {
  const recommendations = []

  if (groups.length === 0) {
    return ['Data appears to be clean with no duplicates detected']
  }

  const analysis = await analyzeDuplicates(groups)

  if (analysis.duplicateRate > 20) {
    recommendations.push('High duplicate rate detected - implement stricter data validation')
  }

  if (analysis.mostCommonMatchReason === 'exact_email_match') {
    recommendations.push('Implement email uniqueness constraint at database level')
  }

  if (analysis.averageGroupSize > 3) {
    recommendations.push('Large duplicate groups found - review data import processes')
  }

  recommendations.push(`Merge ${groups.length} duplicate groups to improve data quality`)
  recommendations.push('Set up automated duplicate detection for new records')

  return recommendations
}

// Helper functions
function calculateEmailSimilarity(email1: string, email2: string): number {
  if (email1 === email2) return 1

  // Check for common variations
  const normalizeEmail = (email: string) => email.toLowerCase().replace(/\+.*@/, '@')
  const normalized1 = normalizeEmail(email1)
  const normalized2 = normalizeEmail(email2)

  if (normalized1 === normalized2) return 0.9

  // Check domain similarity
  const domain1 = email1.split('@')[1]
  const domain2 = email2.split('@')[1]

  if (domain1 === domain2) {
    // Same domain, different local part
    return 0.7
  }

  // Check for typos in domain
  if (calculateStringSimilarity(domain1, domain2) > 0.8) {
    return 0.6
  }

  return 0
}

function calculateNameSimilarity(name1: string, name2: string): number {
  if (!name1 || !name2) return 0

  const normalized1 = normalizeName(name1)
  const normalized2 = normalizeName(name2)

  if (normalized1 === normalized2) return 1

  // Check for name variations
  const parts1 = normalized1.split(' ')
  const parts2 = normalized2.split(' ')

  if (parts1.length === parts2.length) {
    let matchingParts = 0
    for (const part1 of parts1) {
      for (const part2 of parts2) {
        if (calculateStringSimilarity(part1, part2) > 0.8) {
          matchingParts++
          break
        }
      }
    }
    return matchingParts / parts1.length
  }

  return calculateStringSimilarity(normalized1, normalized2)
}

function calculatePhoneSimilarity(phone1: string, phone2: string): number {
  if (!phone1 || !phone2) return 0

  // Normalize phone numbers
  const normalized1 = phone1.replace(/\D/g, '')
  const normalized2 = phone2.replace(/\D/g, '')

  if (normalized1 === normalized2) return 1

  // Check for different formats of same number
  if (normalized1.length === 10 && normalized2.length === 10) {
    return 0.9 // Assume same if same digits
  }

  if (normalized1.length === 11 && normalized2.length === 11 &&
      normalized1.substring(1) === normalized2.substring(1)) {
    return 0.9 // Same number with different country codes
  }

  return 0
}

function calculateComprehensiveSimilarity(contact1: any, contact2: any): number {
  let similarity = 0
  let criteriaCount = 0

  // Email similarity
  if (contact1.email && contact2.email) {
    similarity += calculateEmailSimilarity(contact1.email, contact2.email)
    criteriaCount++
  }

  // Name similarity
  const name1 = contact1.name || [contact1.firstName, contact1.lastName].filter(Boolean).join(' ')
  const name2 = contact2.name || [contact2.firstName, contact2.lastName].filter(Boolean).join(' ')
  if (name1 && name2) {
    similarity += calculateNameSimilarity(name1, name2)
    criteriaCount++
  }

  // Phone similarity
  if (contact1.phone && contact2.phone) {
    similarity += calculatePhoneSimilarity(contact1.phone, contact2.phone)
    criteriaCount++
  }

  // Company similarity
  if (contact1.company && contact2.company) {
    similarity += calculateStringSimilarity(contact1.company, contact2.company)
    criteriaCount++
  }

  return criteriaCount > 0 ? similarity / criteriaCount : 0
}

function getMatchReason(contact1: any, contact2: any, similarity: number): string {
  if (contact1.email === contact2.email) return 'exact_email_match'
  if (contact1.phone === contact2.phone) return 'exact_phone_match'

  const name1 = contact1.name || [contact1.firstName, contact1.lastName].filter(Boolean).join(' ')
  const name2 = contact2.name || [contact2.firstName, contact2.lastName].filter(Boolean).join(' ')
  if (name1 && name1 === name2) return 'exact_name_match'

  if (similarity > 0.8) return 'high_similarity'
  if (similarity > 0.6) return 'medium_similarity'
  return 'low_similarity'
}

function calculateStringSimilarity(str1: string, str2: string): number {
  if (!str1 || !str2) return 0
  if (str1 === str2) return 1

  const longer = str1.length > str2.length ? str1 : str2
  const shorter = str1.length > str2.length ? str2 : str1

  if (longer.length === 0) return 1

  const distance = levenshteinDistance(longer, shorter)
  return (longer.length - distance) / longer.length
}

function levenshteinDistance(str1: string, str2: string): number {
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

function normalizeName(name: string): string {
  return name.toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z\s]/g, '')
}