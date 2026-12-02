import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { HttpError, handleError, jsonOk, newRequestId, preflight, readJsonLimited, requireUser } from '../_shared/auth.ts'

serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight(req)
  const requestId = newRequestId()

  try {
    await requireUser(req)
    const { action, data } = await readJsonLimited(req, 200_000)
    if (!data || typeof data !== 'object') throw new HttpError(400, 'data is required')

    let result
    switch (action) {
      case 'validate':
        result = await validateContactData(data)
        break
      case 'enrich':
        result = await enrichContactData(data)
        break
      case 'process':
        result = await processContactData(data)
        break
      default:
        throw new HttpError(400, 'Unknown action')
    }

    return jsonOk(result, req)
  } catch (error) {
    return handleError(error, requestId, 'contacts', req)
  }
})

async function validateContactData(data: any) {
  // Validate contact data
  const email = typeof data.email === 'string' ? data.email : ''
  const phone = typeof data.phone === 'string' ? data.phone : ''
  const name = typeof data.name === 'string' ? data.name : ''

  const errors = []

  if (!name || name.trim().length < 2) {
    errors.push('Name must be at least 2 characters long')
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push('Valid email is required')
  }

  if (phone && !/^[\+]?[1-9][\d]{0,15}$/.test(phone.replace(/[\s\-\(\)]/g, ''))) {
    errors.push('Valid phone number is required')
  }

  return {
    valid: errors.length === 0,
    errors
  }
}

async function enrichContactData(data: any) {
  // Basic enrichment - in a real app, this would call external APIs
  const enriched = { ...data }

  // Add basic enrichment
  if (typeof data.email === 'string') {
    enriched.emailDomain = data.email.split('@')[1]
  }

  if (typeof data.name === 'string') {
    const nameParts = data.name.trim().split(' ')
    enriched.firstName = nameParts[0]
    enriched.lastName = nameParts.slice(1).join(' ')
  }

  enriched.lastUpdated = new Date().toISOString()

  return enriched
}

async function processContactData(data: any) {
  // Process contact data - could include AI processing
  const processed = await enrichContactData(data)

  // Add processing metadata
  processed.processedAt = new Date().toISOString()
  processed.status = 'processed'

  return processed
}