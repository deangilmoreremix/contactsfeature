import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  HttpError,
  UUID_RE,
  capString,
  handleError,
  jsonOk,
  newRequestId,
  preflight,
  readJsonLimited,
  requireUser,
} from '../_shared/auth.ts'

const EVENT_TYPES = ['interaction', 'milestone', 'status_change', 'ai_insight', 'file_upload']
const STATUSES = ['completed', 'pending', 'in_progress']
const COLUMNS = 'id, contact_id, event_type, title, description, status, event_timestamp, channel, sentiment, score, metadata, is_predicted, created_at, updated_at'

serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight(req)
  const requestId = newRequestId()

  try {
    // The user-scoped client is passed into every helper; RLS limits rows to the caller's contacts.
    const { userClient } = await requireUser(req)
    const { action, contactId, eventData, filters } = await readJsonLimited(req, 100_000)

    let result
    switch (action) {
      case 'get_events':
        result = await getJourneyEvents(userClient, requireUuid(contactId, 'contactId'), filters)
        break
      case 'add_event':
        result = await addJourneyEvent(userClient, requireUuid(contactId, 'contactId'), eventData)
        break
      case 'update_event':
        result = await updateJourneyEvent(userClient, requireUuid(eventData?.id, 'eventData.id'), eventData)
        break
      case 'delete_event':
        result = await deleteJourneyEvent(userClient, requireUuid(eventData?.id, 'eventData.id'))
        break
      case 'get_timeline':
        result = await getJourneyTimeline(userClient, requireUuid(contactId, 'contactId'), filters)
        break
      default:
        throw new HttpError(400, 'Unknown action')
    }

    return jsonOk(result, req)
  } catch (error) {
    return handleError(error, requestId, 'journey-manager', req)
  }
})

function requireUuid(v: unknown, name: string): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new HttpError(400, `${name} is required`)
  return v
}

/** Output rows expose `event_date` (alias of event_timestamp) for existing consumers. */
function shape(row: any) {
  return row ? { ...row, event_date: row.event_timestamp } : row
}

function eventFields(eventData: any) {
  if (!eventData || typeof eventData !== 'object') throw new HttpError(400, 'eventData is required')
  const out: Record<string, unknown> = {}
  if (eventData.eventType !== undefined) {
    if (!EVENT_TYPES.includes(eventData.eventType)) throw new HttpError(400, `eventType must be one of: ${EVENT_TYPES.join(', ')}`)
    out.event_type = eventData.eventType
  }
  if (eventData.title !== undefined) out.title = capString(eventData.title, 300)
  if (eventData.description !== undefined) out.description = capString(eventData.description, 5000)
  if (eventData.eventDate !== undefined) {
    const d = new Date(eventData.eventDate)
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'eventDate is invalid')
    out.event_timestamp = d.toISOString()
  }
  if (eventData.status !== undefined) {
    if (!STATUSES.includes(eventData.status)) throw new HttpError(400, `status must be one of: ${STATUSES.join(', ')}`)
    out.status = eventData.status
  }
  if (eventData.channel !== undefined) out.channel = capString(eventData.channel, 50)
  if (eventData.metadata !== undefined && typeof eventData.metadata === 'object' && eventData.metadata !== null) {
    if (JSON.stringify(eventData.metadata).length > 20_000) throw new HttpError(400, 'metadata too large')
    out.metadata = eventData.metadata
  }
  return out
}

async function getJourneyEvents(db: SupabaseClient, contactId: string, filters: any = {}) {
  filters = filters && typeof filters === 'object' ? filters : {}
  let query = db
    .from('contact_journey_events')
    .select(COLUMNS)
    .eq('contact_id', contactId)
    .order('event_timestamp', { ascending: false })

  if (filters.eventType) query = query.eq('event_type', String(filters.eventType))
  if (filters.status) query = query.eq('status', String(filters.status))
  if (filters.dateFrom) query = query.gte('event_timestamp', String(filters.dateFrom))
  if (filters.dateTo) query = query.lte('event_timestamp', String(filters.dateTo))
  query = query.limit(Math.min(500, Math.max(1, Math.floor(Number(filters.limit)) || 200)))

  const { data, error } = await query
  if (error) throw error
  return (data || []).map(shape)
}

async function addJourneyEvent(db: SupabaseClient, contactId: string, eventData: any) {
  const fields = eventFields(eventData)
  if (!fields.event_type || !fields.title) throw new HttpError(400, 'eventType and title are required')

  // user_id defaults / is checked by RLS through the contact ownership policy.
  const { data, error } = await db
    .from('contact_journey_events')
    .insert([{ contact_id: contactId, status: 'completed', ...fields }])
    .select(COLUMNS)
    .maybeSingle()

  if (error) throw error
  if (!data) throw new HttpError(404, 'Contact not found')
  return shape(data)
}

async function updateJourneyEvent(db: SupabaseClient, eventId: string, eventData: any) {
  const fields = eventFields(eventData)
  if (Object.keys(fields).length === 0) throw new HttpError(400, 'Nothing to update')

  const { data, error } = await db
    .from('contact_journey_events')
    .update(fields)
    .eq('id', eventId)
    .select(COLUMNS)
    .maybeSingle()

  if (error) throw error
  if (!data) throw new HttpError(404, 'Event not found')
  return shape(data)
}

async function deleteJourneyEvent(db: SupabaseClient, eventId: string) {
  const { error } = await db.from('contact_journey_events').delete().eq('id', eventId)
  if (error) throw error
  return { success: true }
}

async function getJourneyTimeline(db: SupabaseClient, contactId: string, filters: any = {}) {
  const events = await getJourneyEvents(db, contactId, filters)

  // Group events by month/year for timeline display
  const groupedEvents = events.reduce((acc: any, event: any) => {
    const date = new Date(event.event_date)
    const monthYear = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    if (!acc[monthYear]) acc[monthYear] = []
    acc[monthYear].push(event)
    return acc
  }, {})

  const sortedMonths = Object.keys(groupedEvents).sort().reverse()

  return {
    timeline: sortedMonths.map(month => ({
      month,
      events: groupedEvents[month].sort((a: any, b: any) =>
        new Date(b.event_date).getTime() - new Date(a.event_date).getTime()
      )
    })),
    totalEvents: events.length,
    summary: generateTimelineSummary(events)
  }
}

function generateTimelineSummary(events: any[]) {
  const summary = {
    totalEvents: events.length,
    completedEvents: 0,
    scheduledEvents: 0,
    inProgressEvents: 0,
    eventTypes: {} as any,
    recentActivity: 0
  }

  const now = new Date()
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)

  events.forEach(event => {
    // Count by status
    switch (event.status) {
      case 'completed':
        summary.completedEvents++
        break
      case 'pending':
        summary.scheduledEvents++
        break
      case 'in_progress':
        summary.inProgressEvents++
        break
    }

    // Count by type
    summary.eventTypes[event.event_type] = (summary.eventTypes[event.event_type] || 0) + 1

    // Count recent activity
    if (new Date(event.event_date) >= thirtyDaysAgo) {
      summary.recentActivity++
    }
  })

  return summary
}