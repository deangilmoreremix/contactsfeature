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

    const body = __body

    // Accepts { meetingData, optimizationType } or the meeting object itself as the body
    // (edgeFunctionService.optimizeMeeting sends the latter).
    const { demo, optimizationType: typeFromBody, meetingData: wrapped, ...rest } = body ?? {}
    const meetingData = wrapped && typeof wrapped === 'object' ? wrapped : rest
    const optimizationType = typeFromBody ?? (wrapped ? undefined : rest.optimizationType)

    if (!meetingData || typeof meetingData !== 'object' || Object.keys(meetingData).length === 0) {
      return jsonResponse({ error: 'Missing meeting data in request body' }, 400)
    }

    // Demo contacts keep the original heuristic optimizer; everything else uses the Responses API.
    if (demo === true) {
      const optimizedMeeting = await optimizeMeeting(meetingData, optimizationType)
      return jsonResponse(optimizedMeeting)
    }

    try {
      const optimizedMeeting = await optimizeMeetingWithAi(meetingData, optimizationType)
      return jsonResponse(optimizedMeeting)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'meeting-optimizer', req)
  }
}))

async function optimizeMeeting(meetingData: any, optimizationType: string) {
  const optimized = {
    originalData: meetingData,
    optimizationType: optimizationType || 'comprehensive',
    optimizedSchedule: {},
    optimizedAgenda: [],
    participantOptimization: {},
    recommendations: [],
    predictedOutcomes: {},
    riskFactors: [],
    optimizedAt: new Date().toISOString()
  }

  switch (optimizationType) {
    case 'schedule':
      optimized.optimizedSchedule = await optimizeSchedule(meetingData)
      break
    case 'agenda':
      optimized.optimizedAgenda = await optimizeAgenda(meetingData)
      break
    case 'participants':
      optimized.participantOptimization = await optimizeParticipants(meetingData)
      break
    default:
      optimized.optimizedSchedule = await optimizeSchedule(meetingData)
      optimized.optimizedAgenda = await optimizeAgenda(meetingData)
      optimized.participantOptimization = await optimizeParticipants(meetingData)
  }

  // Generate recommendations
  optimized.recommendations = await generateMeetingRecommendations(meetingData, optimized)

  // Predict outcomes
  optimized.predictedOutcomes = await predictMeetingOutcomes(meetingData, optimized)

  // Identify risk factors
  optimized.riskFactors = await identifyMeetingRisks(meetingData, optimized)

  return optimized
}

async function optimizeSchedule(meetingData: any) {
  const { participants, duration, preferredTimes, timeZone } = meetingData

  const optimized = {
    recommendedTime: '',
    recommendedDate: '',
    duration: duration || 60,
    timeZone: timeZone || 'UTC',
    alternatives: [],
    reasoning: '',
    confidence: 0
  }

  // Analyze participant availability
  const availability = await analyzeParticipantAvailability(participants)

  // Find optimal time slot
  const optimalSlot = findOptimalTimeSlot(availability, duration, preferredTimes)

  optimized.recommendedTime = optimalSlot.time
  optimized.recommendedDate = optimalSlot.date
  optimized.alternatives = optimalSlot.alternatives
  optimized.reasoning = generateScheduleReasoning(optimalSlot, participants)
  optimized.confidence = calculateScheduleConfidence(optimalSlot, participants)

  return optimized
}

async function optimizeAgenda(meetingData: any) {
  const { topic, participants, objectives, duration } = meetingData

  const optimized = []

  // Estimate time allocation
  const totalDuration = duration || 60
  const timeAllocations = estimateTimeAllocations(participants.length, totalDuration)

  // Generate agenda items
  optimized.push({
    item: 'Introduction & Objectives',
    duration: timeAllocations.introduction,
    presenter: 'Meeting Organizer',
    purpose: 'Set context and expectations'
  })

  if (participants.length > 2) {
    optimized.push({
      item: 'Round-robin Introductions',
      duration: timeAllocations.introductions,
      presenter: 'All Participants',
      purpose: 'Build rapport and understanding'
    })
  }

  optimized.push({
    item: 'Main Discussion: ' + (topic || 'Meeting Topic'),
    duration: timeAllocations.discussion,
    presenter: 'All Participants',
    purpose: 'Address main objectives and topics'
  })

  if (objectives && objectives.length > 0) {
    objectives.forEach((objective: string, index: number) => {
      optimized.push({
        item: `Objective ${index + 1}: ${objective}`,
        duration: Math.max(5, timeAllocations.discussion / objectives.length),
        presenter: 'Relevant Participant',
        purpose: 'Achieve specific meeting goal'
      })
    })
  }

  optimized.push({
    item: 'Action Items & Next Steps',
    duration: timeAllocations.actions,
    presenter: 'All Participants',
    purpose: 'Define follow-up actions and responsibilities'
  })

  optimized.push({
    item: 'Q&A and Closing',
    duration: timeAllocations.closing,
    presenter: 'Meeting Organizer',
    purpose: 'Address remaining questions and summarize'
  })

  return optimized
}

async function optimizeParticipants(meetingData: any) {
  const { participants, objectives } = meetingData

  const optimized = {
    required: [],
    optional: [],
    roles: {},
    preparation: {},
    communication: {}
  }

  // Categorize participants
  for (const participant of participants) {
    const category = await categorizeParticipant(participant, objectives)

    if (category.necessity === 'required') {
      optimized.required.push({
        ...participant,
        role: category.suggestedRole,
        preparation: category.preparationNeeded
      })
    } else {
      optimized.optional.push({
        ...participant,
        role: category.suggestedRole,
        preparation: category.preparationNeeded
      })
    }

    optimized.roles[participant.id] = category.suggestedRole
    optimized.preparation[participant.id] = category.preparationNeeded
  }

  // Optimize communication strategy
  optimized.communication = await optimizeParticipantCommunication(participants)

  return optimized
}

async function generateMeetingRecommendations(meetingData: any, optimized: any) {
  const recommendations = []

  // Duration recommendations
  if (meetingData.duration > 90) {
    recommendations.push('Consider breaking long meetings into shorter sessions')
  }

  // Participant recommendations
  if (optimized.participantOptimization.required.length > 8) {
    recommendations.push('Large participant count detected - consider smaller focused meetings')
  }

  // Agenda recommendations
  const agendaItems = optimized.optimizedAgenda
  const totalAgendaTime = agendaItems.reduce((sum: number, item: any) => sum + item.duration, 0)
  const meetingDuration = meetingData.duration || 60

  if (totalAgendaTime > meetingDuration * 0.9) {
    recommendations.push('Agenda may be too packed - consider prioritizing topics')
  }

  // Preparation recommendations
  recommendations.push('Send agenda and materials 24 hours in advance')
  recommendations.push('Include clear objectives and expected outcomes')

  return recommendations
}

async function predictMeetingOutcomes(meetingData: any, optimized: any) {
  const predictions = {
    successProbability: 0,
    expectedEngagement: '',
    likelyOutcomes: [],
    potentialChallenges: [],
    followUpNeeded: false
  }

  // Calculate success probability
  let successScore = 50

  // Factors affecting success
  if (optimized.optimizedSchedule.confidence > 80) successScore += 15
  if (optimized.participantOptimization.required.length <= 6) successScore += 10
  if (meetingData.objectives && meetingData.objectives.length > 0) successScore += 10
  if (meetingData.preparation && meetingData.preparation.length > 0) successScore += 10

  predictions.successProbability = Math.min(100, successScore)

  // Predict engagement level
  if (successScore > 80) predictions.expectedEngagement = 'High'
  else if (successScore > 60) predictions.expectedEngagement = 'Medium'
  else predictions.expectedEngagement = 'Low'

  // Predict outcomes
  if (meetingData.objectives) {
    predictions.likelyOutcomes = meetingData.objectives.map((obj: string) =>
      `Progress on: ${obj}`
    )
  }

  // Identify potential challenges
  if (optimized.riskFactors.length > 0) {
    predictions.potentialChallenges = optimized.riskFactors.slice(0, 3)
  }

  predictions.followUpNeeded = meetingData.duration > 60 || optimized.participantOptimization.required.length > 4

  return predictions
}

async function identifyMeetingRisks(meetingData: any, optimized: any) {
  const risks = []

  // Scheduling risks
  if (optimized.optimizedSchedule.confidence < 60) {
    risks.push('Low scheduling confidence - participants may have conflicts')
  }

  // Duration risks
  if (meetingData.duration > 120) {
    risks.push('Long meeting duration may lead to fatigue and reduced engagement')
  }

  // Participant risks
  if (optimized.participantOptimization.required.length > 10) {
    risks.push('Large participant count may hinder productive discussion')
  }

  // Preparation risks
  if (!meetingData.agenda) {
    risks.push('No agenda provided - meeting may lack direction')
  }

  // Time zone risks
  const timeZones = meetingData.participants?.map((p: any) => p.timeZone).filter(Boolean) || []
  if (timeZones.length > 1 && new Set(timeZones).size > 1) {
    risks.push('Multiple time zones - consider rotating meeting times')
  }

  return risks
}

// Helper functions
async function analyzeParticipantAvailability(participants: any[]) {
  // Placeholder for availability analysis
  return {
    commonSlots: [
      { date: '2024-01-15', time: '10:00', available: participants.length },
      { date: '2024-01-15', time: '14:00', available: participants.length - 1 },
      { date: '2024-01-16', time: '11:00', available: participants.length }
    ]
  }
}

function findOptimalTimeSlot(availability: any, duration: number, preferredTimes: any) {
  // Find the slot with maximum availability
  let optimal = availability.commonSlots[0]

  for (const slot of availability.commonSlots) {
    if (slot.available > optimal.available) {
      optimal = slot
    }
  }

  return {
    date: optimal.date,
    time: optimal.time,
    alternatives: availability.commonSlots.slice(1, 4)
  }
}

function generateScheduleReasoning(optimalSlot: any, participants: any[]) {
  return `Selected ${optimalSlot.date} at ${optimalSlot.time} based on maximum participant availability (${participants.length} participants can attend)`
}

function calculateScheduleConfidence(optimalSlot: any, participants: any[]) {
  const availabilityRate = optimalSlot.available / participants.length
  return Math.round(availabilityRate * 100)
}

function estimateTimeAllocations(participantCount: number, totalDuration: number) {
  const allocations = {
    introduction: Math.max(5, Math.min(10, totalDuration * 0.1)),
    introductions: participantCount > 2 ? participantCount * 2 : 0,
    discussion: 0,
    actions: Math.max(10, Math.min(15, totalDuration * 0.2)),
    closing: Math.max(5, Math.min(10, totalDuration * 0.1))
  }

  // Calculate discussion time as remainder
  allocations.discussion = totalDuration -
    allocations.introduction -
    allocations.introductions -
    allocations.actions -
    allocations.closing

  return allocations
}

async function categorizeParticipant(participant: any, objectives: any[]) {
  const category = {
    necessity: 'optional',
    suggestedRole: 'Participant',
    preparationNeeded: []
  }

  // Determine necessity based on role and objectives
  if (participant.role === 'decision-maker' || participant.title?.includes('VP') || participant.title?.includes('Director')) {
    category.necessity = 'required'
    category.suggestedRole = 'Decision Maker'
  } else if (participant.expertise && objectives.some((obj: string) => obj.toLowerCase().includes(participant.expertise.toLowerCase()))) {
    category.necessity = 'required'
    category.suggestedRole = 'Subject Matter Expert'
  }

  // Determine preparation needed
  if (objectives && objectives.length > 0) {
    category.preparationNeeded.push('Review meeting objectives')
  }

  if (participant.role === 'presenter') {
    category.preparationNeeded.push('Prepare presentation materials')
    category.suggestedRole = 'Presenter'
  }

  return category
}

async function optimizeParticipantCommunication(participants: any[]) {
  const communication = {
    primaryChannel: 'video',
    backupChannels: ['phone', 'email'],
    materials: [],
    reminders: []
  }

  // Determine best communication method
  const timeZones = participants.map(p => p.timeZone).filter(Boolean)
  if (timeZones.length > 1 && new Set(timeZones).size > 1) {
    communication.primaryChannel = 'async'
    communication.backupChannels = ['email', 'chat']
  }

  // Recommend materials
  communication.materials = [
    'Meeting agenda',
    'Participant list',
    'Background materials'
  ]

  // Set up reminders
  communication.reminders = [
    { timing: '24 hours before', message: 'Meeting reminder with agenda' },
    { timing: '1 hour before', message: 'Final reminder with meeting link' }
  ]

  return communication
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
  console.error('[meeting-optimizer] AI call failed:', message)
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

const MEETING_SCHEMA = {
  type: 'object',
  properties: {
    schedule: {
      type: 'object',
      properties: {
        recommendedDate: { type: ['string', 'null'], description: 'YYYY-MM-DD, only if supplied availability or preferred times allow it; otherwise null.' },
        recommendedTime: { type: ['string', 'null'], description: 'HH:MM 24h in the meeting time zone, same rule.' },
        duration: { type: 'integer', description: 'Minutes.' },
        timeZone: { type: ['string', 'null'] },
        alternatives: {
          type: 'array',
          items: {
            type: 'object',
            properties: { date: { type: 'string' }, time: { type: 'string' } },
            required: ['date', 'time'],
          },
          description: 'Alternative slots taken only from supplied availability / preferred times.',
        },
        reasoning: { type: 'string' },
        confidence: { type: 'integer', description: '0-100. Low (or 0) when no availability was supplied.' },
      },
      required: ['recommendedDate', 'recommendedTime', 'duration', 'timeZone', 'alternatives', 'reasoning', 'confidence'],
    },
    agenda: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: { type: 'string' },
          duration: { type: 'integer', description: 'Minutes; all items together must fit within the meeting duration.' },
          presenter: { type: 'string', description: 'A supplied participant name or role such as "Organizer"; never invent people.' },
          purpose: { type: 'string' },
        },
        required: ['item', 'duration', 'presenter', 'purpose'],
      },
    },
    participants: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: ['string', 'null'] },
          name: { type: ['string', 'null'] },
          necessity: { type: 'string', enum: ['required', 'optional'] },
          role: { type: 'string' },
          preparation: { type: 'string' },
        },
        required: ['id', 'name', 'necessity', 'role', 'preparation'],
      },
    },
    communicationPlan: { type: 'string', description: 'How to coordinate the participants before and after the meeting.' },
    recommendations: { type: 'array', items: { type: 'string' } },
    predictedOutcomes: {
      type: 'object',
      properties: {
        successProbability: { type: ['integer', 'null'], description: '0-100 rough estimate, null if data is too thin.' },
        expectedEngagement: { type: 'string', enum: ['Low', 'Medium', 'High', 'Unknown'] },
        likelyOutcomes: { type: 'array', items: { type: 'string' } },
        potentialChallenges: { type: 'array', items: { type: 'string' } },
        followUpNeeded: { type: 'boolean' },
      },
      required: ['successProbability', 'expectedEngagement', 'likelyOutcomes', 'potentialChallenges', 'followUpNeeded'],
    },
    riskFactors: { type: 'array', items: { type: 'string' } },
    dataGaps: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'integer', description: '0-100 overall. Lower when the meeting details are sparse.' },
  },
  required: [
    'schedule', 'agenda', 'participants', 'communicationPlan', 'recommendations',
    'predictedOutcomes', 'riskFactors', 'dataGaps', 'confidence',
  ],
}

async function optimizeMeetingWithAi(meetingData: any, optimizationType: string) {
  const type = optimizationType || 'comprehensive'
  const participants: any[] = Array.isArray(meetingData.participants) ? meetingData.participants : []
  const duration = Number(meetingData.duration) > 0 ? Number(meetingData.duration) : 60

  const { data: ai, model, citations } = await createStructured<any>({
    tier: 'default',
    instructions: [
      'You help a solopreneur plan an effective business meeting.',
      `Requested optimization: ${type} (schedule, agenda, participants, or comprehensive). Still fill every field of the schema.`,
      'Use ONLY the meeting details supplied. Never invent participants, availability, calendar conflicts, topics or objectives.',
      'Scheduling: you have no calendar access. Recommend a date/time ONLY if the supplied availability or preferred times allow it; otherwise return null for date and time, no alternatives, confidence 0 and explain in reasoning that availability is needed. Never fabricate free slots.',
      `Agenda: build it from the supplied topic and objectives; item durations must sum to at most ${duration} minutes (leave a short buffer). Presenters must be supplied participants or generic roles.`,
      'Participants: classify each supplied participant as required or optional with a role and short preparation note. Return every supplied participant exactly once and copy their id/name as given.',
      'Predicted outcomes are rough judgments; give a success probability only if the details support it and lower the confidence when they are sparse.',
      `Today's date is ${todayIso()}.`,
    ].join('\n'),
    input: `Meeting details (JSON):\n${compact(meetingData, 20000)}`,
    schema: MEETING_SCHEMA,
    schemaName: 'meeting_optimization',
    maxOutputTokens: 2500,
  })

  const findParticipant = (p: any) =>
    participants.find((orig) => (p.id && String(orig.id) === String(p.id)) || (p.name && orig.name === p.name)) || {}

  const required: any[] = []
  const optional: any[] = []
  const roles: Record<string, string> = {}
  const preparation: Record<string, string> = {}
  for (const p of ai.participants) {
    const original = findParticipant(p)
    const entry = { ...original, ...(p.id ? { id: p.id } : {}), ...(p.name ? { name: p.name } : {}), role: p.role, preparation: p.preparation }
    ;(p.necessity === 'required' ? required : optional).push(entry)
    const key = String(p.id ?? p.name ?? `participant_${required.length + optional.length}`)
    roles[key] = p.role
    preparation[key] = p.preparation
  }

  const useSchedule = type === 'comprehensive' || type === 'schedule' || !['agenda', 'participants'].includes(type)
  const useAgenda = type === 'comprehensive' || type === 'agenda' || !['schedule', 'participants'].includes(type)
  const useParticipants = type === 'comprehensive' || type === 'participants' || !['schedule', 'agenda'].includes(type)

  return {
    originalData: meetingData,
    optimizationType: type,
    optimizedSchedule: useSchedule
      ? {
          recommendedTime: ai.schedule.recommendedTime ?? '',
          recommendedDate: ai.schedule.recommendedDate ?? '',
          duration: ai.schedule.duration || duration,
          timeZone: ai.schedule.timeZone || meetingData.timeZone || 'UTC',
          alternatives: ai.schedule.alternatives,
          reasoning: ai.schedule.reasoning,
          confidence: ai.schedule.confidence,
        }
      : {},
    optimizedAgenda: useAgenda ? ai.agenda : [],
    participantOptimization: useParticipants
      ? { required, optional, roles, preparation, communication: ai.communicationPlan }
      : {},
    recommendations: ai.recommendations,
    predictedOutcomes: ai.predictedOutcomes,
    riskFactors: ai.riskFactors,
    dataGaps: ai.dataGaps,
    confidence: ai.confidence,
    model,
    citations,
    optimizedAt: new Date().toISOString(),
  }
}
