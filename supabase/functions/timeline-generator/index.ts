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

    // Accepts { entityId, entityType, options } or { contactId, options }
    // (edgeFunctionService.generateTimeline sends the latter).
    const entityId = body?.entityId ?? body?.contactId
    const entityType = body?.entityType ?? (body?.contactId ? 'contact' : undefined)
    const options = body?.options ?? {}

    if (!entityId) {
      return jsonResponse({ error: 'Missing "entityId" (or "contactId") in request body' }, 400)
    }

    // Demo contacts keep the original sample timeline; everything else is built from real records.
    if (body?.demo === true) {
      const timeline = await generateTimeline(entityId, entityType, options)
      return jsonResponse(timeline)
    }

    let events: any[]
    try {
      events = await loadTimelineEvents(supabaseClient, entityId, entityType, options)
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : String(loadError)
      console.error('[timeline-generator] failed to load events:', message)
      return jsonResponse({ error: 'Failed to load timeline events' }, 500)
    }

    try {
      const timeline = await generateAiTimeline(entityId, entityType, events)
      return jsonResponse(timeline)
    } catch (aiError) {
      if (isUserKeyError(aiError)) throw aiError // BYOK: surfaces as HTTP 402 via handleError
      return aiFailure(aiError)
    }
  } catch (error) {
    return handleError(error, requestId, 'timeline-generator', req)
  }
}))

async function generateTimeline(entityId: string, entityType: string, options: any = {}) {
  const timeline = {
    entityId,
    entityType,
    events: [],
    milestones: [],
    phases: [],
    predictions: [],
    summary: {},
    generatedAt: new Date().toISOString()
  }

  switch (entityType) {
    case 'contact':
      timeline.events = await generateContactTimeline(entityId, options)
      break
    case 'deal':
      timeline.events = await generateDealTimeline(entityId, options)
      break
    case 'company':
      timeline.events = await generateCompanyTimeline(entityId, options)
      break
    case 'campaign':
      timeline.events = await generateCampaignTimeline(entityId, options)
      break
    default:
      timeline.events = await generateGenericTimeline(entityId, options)
  }

  // Identify milestones
  timeline.milestones = identifyMilestones(timeline.events)

  // Determine phases
  timeline.phases = determinePhases(timeline.events)

  // Generate predictions
  timeline.predictions = await generateTimelinePredictions(timeline.events, entityType)

  // Create summary
  timeline.summary = generateTimelineSummary(timeline)

  return timeline
}

async function generateContactTimeline(contactId: string, options: any) {
  const events = []

  // In a real implementation, these would come from database queries
  // For now, generating sample events based on contact lifecycle

  // First contact
  events.push({
    id: 'first_contact',
    type: 'contact',
    title: 'First Contact Made',
    description: 'Initial contact established through inbound inquiry',
    date: '2024-01-15T10:30:00Z',
    category: 'engagement',
    importance: 'high',
    metadata: {
      channel: 'website',
      source: 'organic_search'
    }
  })

  // Email engagement
  events.push({
    id: 'email_opened',
    type: 'engagement',
    title: 'Welcome Email Opened',
    description: 'Contact opened the welcome email campaign',
    date: '2024-01-16T14:22:00Z',
    category: 'engagement',
    importance: 'medium',
    metadata: {
      campaign: 'welcome_series',
      opened: true,
      clicked: false
    }
  })

  // Meeting booked
  events.push({
    id: 'meeting_booked',
    type: 'meeting',
    title: 'Discovery Call Scheduled',
    description: '30-minute discovery call booked for next week',
    date: '2024-01-20T15:00:00Z',
    category: 'meeting',
    importance: 'high',
    metadata: {
      duration: 30,
      agenda: ['Company overview', 'Pain points discussion', 'Solution exploration']
    }
  })

  // Meeting completed
  events.push({
    id: 'meeting_completed',
    type: 'meeting',
    title: 'Discovery Call Completed',
    description: 'Productive discussion about automation needs and current challenges',
    date: '2024-01-22T15:00:00Z',
    category: 'meeting',
    importance: 'high',
    metadata: {
      duration: 35,
      outcome: 'positive',
      nextSteps: ['Send proposal', 'Schedule follow-up']
    }
  })

  // Proposal sent
  events.push({
    id: 'proposal_sent',
    type: 'proposal',
    title: 'Custom Proposal Delivered',
    description: 'Tailored automation solution proposal sent with pricing',
    date: '2024-01-25T11:15:00Z',
    category: 'sales',
    importance: 'high',
    metadata: {
      value: 15000,
      validUntil: '2024-02-25',
      includes: ['Implementation', 'Training', 'Support']
    }
  })

  // Follow-up
  events.push({
    id: 'follow_up',
    type: 'followup',
    title: 'Proposal Follow-up',
    description: 'Called to discuss proposal and answer questions',
    date: '2024-02-01T10:45:00Z',
    category: 'followup',
    importance: 'medium',
    metadata: {
      channel: 'phone',
      duration: 15,
      outcome: 'needs_more_time'
    }
  })

  // Deal closed
  events.push({
    id: 'deal_closed',
    type: 'milestone',
    title: 'Deal Closed - Won',
    description: 'Contact signed the proposal and deal is now closed',
    date: '2024-02-15T16:30:00Z',
    category: 'milestone',
    importance: 'critical',
    metadata: {
      value: 15000,
      closeDate: '2024-02-15',
      paymentTerms: 'net_30'
    }
  })

  // Onboarding started
  events.push({
    id: 'onboarding_started',
    type: 'onboarding',
    title: 'Implementation Planning Begun',
    description: 'Kickoff meeting scheduled and implementation timeline created',
    date: '2024-02-20T13:00:00Z',
    category: 'implementation',
    importance: 'high',
    metadata: {
      kickoffDate: '2024-02-25',
      projectManager: 'Sarah Johnson',
      timeline: '6 weeks'
    }
  })

  // Sort events by date
  return events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
}

async function generateDealTimeline(dealId: string, options: any) {
  const events = []

  // Deal creation
  events.push({
    id: 'deal_created',
    type: 'creation',
    title: 'Deal Created',
    description: 'New deal opportunity identified and entered into pipeline',
    date: '2024-01-10T09:00:00Z',
    category: 'creation',
    importance: 'high',
    metadata: {
      source: 'inbound_inquiry',
      initialValue: 25000
    }
  })

  // Qualification
  events.push({
    id: 'qualification_started',
    type: 'qualification',
    title: 'Qualification Process Started',
    description: 'BANT qualification criteria being evaluated',
    date: '2024-01-12T11:30:00Z',
    category: 'qualification',
    importance: 'high',
    metadata: {
      bant: {
        budget: 'confirmed',
        authority: 'pending',
        need: 'confirmed',
        timeline: '3_months'
      }
    }
  })

  // Demo scheduled
  events.push({
    id: 'demo_scheduled',
    type: 'demo',
    title: 'Product Demo Scheduled',
    description: '45-minute product demonstration scheduled with key stakeholders',
    date: '2024-01-18T14:00:00Z',
    category: 'demo',
    importance: 'high',
    metadata: {
      attendees: ['CEO', 'CTO', 'VP Sales'],
      duration: 45,
      focus: 'automation_workflows'
    }
  })

  // Demo completed
  events.push({
    id: 'demo_completed',
    type: 'demo',
    title: 'Product Demo Completed',
    description: 'Demo went well, strong interest shown in automation features',
    date: '2024-01-18T14:45:00Z',
    category: 'demo',
    importance: 'high',
    metadata: {
      outcome: 'positive',
      feedback: 'Impressed with ease of use',
      objections: ['Integration timeline']
    }
  })

  // Proposal requested
  events.push({
    id: 'proposal_requested',
    type: 'proposal',
    title: 'Custom Proposal Requested',
    description: 'Client requested customized proposal with specific requirements',
    date: '2024-01-22T10:15:00Z',
    category: 'proposal',
    importance: 'high',
    metadata: {
      requirements: ['Custom integrations', 'Training', '24/7 support'],
      deadline: '2024-01-30'
    }
  })

  // Negotiation started
  events.push({
    id: 'negotiation_started',
    type: 'negotiation',
    title: 'Price Negotiation Begun',
    description: 'Client negotiating on pricing and contract terms',
    date: '2024-02-05T16:00:00Z',
    category: 'negotiation',
    importance: 'high',
    metadata: {
      initialOffer: 25000,
      clientCounter: 22000,
      stickingPoints: ['Annual contract', 'Custom development']
    }
  })

  // Contract signed
  events.push({
    id: 'contract_signed',
    type: 'milestone',
    title: 'Contract Signed',
    description: 'Deal successfully closed with agreed terms',
    date: '2024-02-12T12:00:00Z',
    category: 'milestone',
    importance: 'critical',
    metadata: {
      finalValue: 23500,
      contractLength: '12_months',
      paymentTerms: 'monthly'
    }
  })

  return events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
}

async function generateCompanyTimeline(companyId: string, options: any) {
  const events = []

  // Company founded
  events.push({
    id: 'company_founded',
    type: 'milestone',
    title: 'Company Founded',
    description: 'Company established and began operations',
    date: '2018-03-15T00:00:00Z',
    category: 'foundation',
    importance: 'critical',
    metadata: {
      founders: ['John Smith', 'Jane Doe'],
      industry: 'SaaS',
      initialFocus: 'Business automation'
    }
  })

  // Funding rounds
  events.push({
    id: 'seed_funding',
    type: 'funding',
    title: 'Seed Funding Round',
    description: 'Raised $2M in seed funding from angel investors',
    date: '2019-01-20T00:00:00Z',
    category: 'funding',
    importance: 'high',
    metadata: {
      amount: 2000000,
      investors: ['Angel Investor Group'],
      valuation: 8000000
    }
  })

  // Product launches
  events.push({
    id: 'product_launch_v1',
    type: 'product',
    title: 'Version 1.0 Launch',
    description: 'First major product release with core automation features',
    date: '2019-06-01T00:00:00Z',
    category: 'product',
    importance: 'high',
    metadata: {
      version: '1.0',
      features: ['Workflow automation', 'API integrations'],
      users: 500
    }
  })

  // Growth milestones
  events.push({
    id: 'user_milestone_1000',
    type: 'growth',
    title: 'Reached 1,000 Users',
    description: 'Customer base reached 1,000 active users',
    date: '2019-12-15T00:00:00Z',
    category: 'growth',
    importance: 'high',
    metadata: {
      userCount: 1000,
      growthRate: '25%_monthly',
      churnRate: '5%'
    }
  })

  // Series A funding
  events.push({
    id: 'series_a_funding',
    type: 'funding',
    title: 'Series A Funding',
    description: 'Raised $15M in Series A funding led by top-tier VC',
    date: '2020-08-10T00:00:00Z',
    category: 'funding',
    importance: 'critical',
    metadata: {
      amount: 15000000,
      leadInvestor: 'Sequoia Capital',
      valuation: 60000000,
      useOfFunds: ['Product development', 'Market expansion', 'Team growth']
    }
  })

  // Major hires
  events.push({
    id: 'key_hire_cto',
    type: 'team',
    title: 'CTO Appointment',
    description: 'Hired experienced CTO to lead technical vision',
    date: '2020-09-01T00:00:00Z',
    category: 'team',
    importance: 'high',
    metadata: {
      position: 'CTO',
      name: 'Michael Chen',
      background: 'Former head of engineering at major SaaS company'
    }
  })

  // Expansion
  events.push({
    id: 'office_expansion',
    type: 'expansion',
    title: 'New Office Opening',
    description: 'Opened new office in San Francisco to support team growth',
    date: '2021-03-01T00:00:00Z',
    category: 'expansion',
    importance: 'medium',
    metadata: {
      location: 'San Francisco, CA',
      size: '10,000_sq_ft',
      headcount: 75
    }
  })

  return events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
}

async function generateCampaignTimeline(campaignId: string, options: any) {
  const events = []

  // Campaign planning
  events.push({
    id: 'campaign_planning',
    type: 'planning',
    title: 'Campaign Planning Started',
    description: 'Team began planning the Q1 product launch campaign',
    date: '2024-01-05T09:00:00Z',
    category: 'planning',
    importance: 'high',
    metadata: {
      campaignType: 'product_launch',
      targetAudience: 'existing_customers',
      channels: ['email', 'social', 'website']
    }
  })

  // Content creation
  events.push({
    id: 'content_creation',
    type: 'content',
    title: 'Campaign Content Created',
    description: 'Email templates, social posts, and landing pages completed',
    date: '2024-01-12T17:00:00Z',
    category: 'content',
    importance: 'high',
    metadata: {
      assets: ['5_email_templates', '10_social_posts', '3_landing_pages'],
      creativeDirection: 'Modern and professional'
    }
  })

  // Testing phase
  events.push({
    id: 'testing_phase',
    type: 'testing',
    title: 'Campaign Testing Completed',
    description: 'A/B testing, link checking, and deliverability testing finished',
    date: '2024-01-18T14:30:00Z',
    category: 'testing',
    importance: 'medium',
    metadata: {
      tests: ['A/B_subject_lines', 'link_validation', 'spam_testing'],
      results: 'All tests passed successfully'
    }
  })

  // Launch
  events.push({
    id: 'campaign_launch',
    type: 'launch',
    title: 'Campaign Launched',
    description: 'Q1 product launch campaign went live across all channels',
    date: '2024-01-22T08:00:00Z',
    category: 'launch',
    importance: 'critical',
    metadata: {
      reach: 50000,
      channels: ['Email: 25K', 'Social: 15K', 'Website: 10K'],
      budget: 15000
    }
  })

  // Performance monitoring
  events.push({
    id: 'performance_monitoring',
    type: 'monitoring',
    title: 'Performance Monitoring Active',
    description: 'Real-time tracking of campaign metrics and engagement',
    date: '2024-01-22T08:15:00Z',
    category: 'monitoring',
    importance: 'high',
    metadata: {
      metrics: ['open_rate', 'click_rate', 'conversion_rate'],
      alerts: 'Set up for anomalies'
    }
  })

  // Optimization
  events.push({
    id: 'campaign_optimization',
    type: 'optimization',
    title: 'Campaign Optimization Applied',
    description: 'Made adjustments based on initial performance data',
    date: '2024-01-25T11:00:00Z',
    category: 'optimization',
    importance: 'medium',
    metadata: {
      changes: ['Updated subject line', 'Modified send time'],
      impact: '+15%_open_rate'
    }
  })

  // Completion
  events.push({
    id: 'campaign_completion',
    type: 'completion',
    title: 'Campaign Completed',
    description: 'Campaign reached all targets and concluded successfully',
    date: '2024-02-05T18:00:00Z',
    category: 'completion',
    importance: 'high',
    metadata: {
      results: {
        opens: 12500,
        clicks: 1875,
        conversions: 125,
        roi: 320
      }
    }
  })

  return events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
}

async function generateGenericTimeline(entityId: string, options: any) {
  const events = []

  // Generate sample events for demonstration
  const eventTypes = ['creation', 'update', 'milestone', 'interaction', 'completion']

  for (let i = 0; i < 8; i++) {
    const eventDate = new Date()
    eventDate.setDate(eventDate.getDate() - (7 - i))

    events.push({
      id: `event_${i + 1}`,
      type: eventTypes[i % eventTypes.length],
      title: `Timeline Event ${i + 1}`,
      description: `This is a sample timeline event for demonstration purposes`,
      date: eventDate.toISOString(),
      category: 'general',
      importance: i % 2 === 0 ? 'high' : 'medium',
      metadata: {
        sequence: i + 1,
        generated: true
      }
    })
  }

  return events
}

function identifyMilestones(events: any[]) {
  const milestones = []

  // Identify high-importance events as milestones
  events.forEach(event => {
    if (event.importance === 'critical' || event.type === 'milestone') {
      milestones.push({
        ...event,
        milestoneType: 'critical'
      })
    } else if (event.importance === 'high' && ['meeting', 'demo', 'proposal', 'funding', 'launch'].includes(event.category)) {
      milestones.push({
        ...event,
        milestoneType: 'major'
      })
    }
  })

  return milestones
}

function determinePhases(events: any[]) {
  const phases = []

  if (events.length === 0) return phases

  // Sort events by date
  const sortedEvents = [...events].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

  // Define phases based on event types and timing
  let currentPhase = {
    name: 'Initial',
    startDate: sortedEvents[0].date,
    endDate: null,
    events: [],
    characteristics: []
  }

  sortedEvents.forEach((event, index) => {
    currentPhase.events.push(event)

    // Check if we should start a new phase
    if (index < sortedEvents.length - 1) {
      const nextEvent = sortedEvents[index + 1]
      const daysBetween = (new Date(nextEvent.date).getTime() - new Date(event.date).getTime()) / (1000 * 60 * 60 * 24)

      if (daysBetween > 30 || event.type === 'milestone') {
        currentPhase.endDate = event.date
        phases.push(currentPhase)

        currentPhase = {
          name: getPhaseName(event, nextEvent),
          startDate: nextEvent.date,
          endDate: null,
          events: [],
          characteristics: []
        }
      }
    }
  })

  // Close the final phase
  currentPhase.endDate = sortedEvents[sortedEvents.length - 1].date
  phases.push(currentPhase)

  return phases
}

async function generateTimelinePredictions(events: any[], entityType: string) {
  const predictions = []

  if (events.length === 0) return predictions

  const lastEvent = events[events.length - 1]
  const lastDate = new Date(lastEvent.date)

  // Predict next interaction based on patterns
  const avgInterval = calculateAverageInterval(events)
  const nextInteractionDate = new Date(lastDate.getTime() + avgInterval)

  predictions.push({
    type: 'next_interaction',
    description: 'Predicted next interaction based on historical patterns',
    predictedDate: nextInteractionDate.toISOString(),
    confidence: 0.75,
    factors: ['Historical interaction frequency', 'Recent engagement patterns']
  })

  // Predict milestone achievement
  if (entityType === 'deal') {
    const dealProgress = calculateDealProgress(events)
    const estimatedCloseDate = predictDealClose(events)

    predictions.push({
      type: 'deal_closure',
      description: 'Estimated deal closure date',
      predictedDate: estimatedCloseDate.toISOString(),
      confidence: 0.65,
      factors: ['Deal stage', 'Engagement level', 'Historical conversion rates']
    })
  }

  // Predict engagement level
  const engagementTrend = analyzeEngagementTrend(events)
  predictions.push({
    type: 'engagement_forecast',
    description: `Engagement level predicted to be ${engagementTrend.direction}`,
    predictedDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    confidence: 0.70,
    factors: ['Recent interaction patterns', 'Communication frequency']
  })

  return predictions
}

function generateTimelineSummary(timeline: any) {
  const summary = {
    totalEvents: timeline.events.length,
    dateRange: {},
    mostActivePeriod: '',
    keyMetrics: {},
    overallTrend: '',
    insights: []
  }

  if (timeline.events.length === 0) return summary

  // Calculate date range
  const dates = timeline.events.map(e => new Date(e.date))
  summary.dateRange = {
    start: new Date(Math.min(...dates.map(d => d.getTime()))).toISOString(),
    end: new Date(Math.max(...dates.map(d => d.getTime()))).toISOString()
  }

  // Find most active period
  const activityByMonth = {}
  dates.forEach(date => {
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    activityByMonth[monthKey] = (activityByMonth[monthKey] || 0) + 1
  })

  const mostActiveMonth = Object.entries(activityByMonth)
    .sort(([,a], [,b]) => (b as number) - (a as number))[0]

  summary.mostActivePeriod = mostActiveMonth ? mostActiveMonth[0] : 'N/A'

  // Calculate key metrics
  summary.keyMetrics = {
    averageEventsPerMonth: timeline.events.length / Math.max(1, Object.keys(activityByMonth).length),
    milestoneCount: timeline.milestones.length,
    phaseCount: timeline.phases.length
  }

  // Determine overall trend
  const recentEvents = timeline.events.slice(-5)
  const olderEvents = timeline.events.slice(-10, -5)

  if (recentEvents.length > 0 && olderEvents.length > 0) {
    const recentAvgInterval = calculateAverageInterval(recentEvents)
    const olderAvgInterval = calculateAverageInterval(olderEvents)

    if (recentAvgInterval < olderAvgInterval) {
      summary.overallTrend = 'accelerating'
    } else if (recentAvgInterval > olderAvgInterval) {
      summary.overallTrend = 'slowing'
    } else {
      summary.overallTrend = 'stable'
    }
  } else {
    summary.overallTrend = 'insufficient_data'
  }

  // Generate insights
  if (timeline.milestones.length > timeline.events.length * 0.3) {
    summary.insights.push('High proportion of milestone events indicates significant progress')
  }

  if (summary.overallTrend === 'accelerating') {
    summary.insights.push('Activity is accelerating, indicating growing engagement')
  }

  return summary
}

function getPhaseName(currentEvent: any, nextEvent: any) {
  const phaseMap = {
    'creation': 'Planning',
    'qualification': 'Discovery',
    'demo': 'Evaluation',
    'proposal': 'Negotiation',
    'negotiation': 'Closing',
    'milestone': 'Implementation',
    'funding': 'Growth',
    'product': 'Development',
    'launch': 'Execution'
  }

  return phaseMap[nextEvent.category] || phaseMap[nextEvent.type] || 'Active'
}

function calculateAverageInterval(events: any[]) {
  if (events.length < 2) return 30 * 24 * 60 * 60 * 1000 // 30 days default

  const intervals = []
  for (let i = 1; i < events.length; i++) {
    const interval = new Date(events[i].date).getTime() - new Date(events[i - 1].date).getTime()
    intervals.push(interval)
  }

  return intervals.reduce((a, b) => a + b, 0) / intervals.length
}

function calculateDealProgress(events: any[]) {
  // Simple progress calculation based on event types
  const progressIndicators = {
    'creation': 10,
    'qualification': 25,
    'demo': 50,
    'proposal': 75,
    'negotiation': 90,
    'milestone': 100
  }

  let maxProgress = 0
  events.forEach(event => {
    const progress = progressIndicators[event.type] || progressIndicators[event.category] || 0
    maxProgress = Math.max(maxProgress, progress)
  })

  return maxProgress
}

function predictDealClose(events: any[]) {
  const progress = calculateDealProgress(events)
  const baseDate = new Date(events[events.length - 1].date)

  // Estimate time to close based on current progress
  let daysToClose = 30 // Default
  if (progress < 25) daysToClose = 60
  else if (progress < 50) daysToClose = 45
  else if (progress < 75) daysToClose = 30
  else if (progress < 90) daysToClose = 15
  else daysToClose = 7

  return new Date(baseDate.getTime() + daysToClose * 24 * 60 * 60 * 1000)
}

function analyzeEngagementTrend(events: any[]) {
  if (events.length < 3) return { direction: 'stable' }

  const recent = events.slice(-3)
  const older = events.slice(-6, -3)

  const recentEngagement = recent.filter(e => e.category === 'engagement').length
  const olderEngagement = older.filter(e => e.category === 'engagement').length

  if (recentEngagement > olderEngagement) return { direction: 'increasing' }
  if (recentEngagement < olderEngagement) return { direction: 'decreasing' }
  return { direction: 'stable' }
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
  console.error('[timeline-generator] AI call failed:', message)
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
// Real data + AI path (OpenAI Responses API)
// ---------------------------------------------------------------------------

/**
 * Collects real events. Contacts: journey events, notes and emails from the database (RLS applies,
 * the client carries the caller's JWT). Other entity types, or extra events: options.events.
 */
async function loadTimelineEvents(supabaseClient: any, entityId: string, entityType: string | undefined, options: any) {
  const events: any[] = []
  const limit = Math.min(Number(options?.limit) || 150, 300)

  if (!entityType || entityType === 'contact') {
    const [journey, notes, emails] = await Promise.all([
      supabaseClient
        .from('contact_journey_events')
        .select('id, event_type, title, description, status, event_timestamp, channel, sentiment, score, metadata, is_predicted')
        .eq('contact_id', entityId)
        .order('event_timestamp', { ascending: false })
        .limit(limit),
      supabaseClient
        .from('notes')
        .select('id, content, note_type, created_at')
        .eq('contact_id', entityId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabaseClient
        .from('emails')
        .select('id, subject, body_text, sent_at, created_at, status, is_inbound, opened_at, clicked_at, replied_at')
        .eq('contact_id', entityId)
        .order('created_at', { ascending: false })
        .limit(50),
    ])

    if (journey.error) throw new Error(`contact_journey_events: ${journey.error.message}`)
    // Notes/emails are supplementary; surface errors from the primary table only.
    for (const e of journey.data ?? []) {
      if (e.is_predicted) continue
      events.push({
        id: `journey_${e.id}`,
        type: e.event_type,
        title: e.title,
        description: e.description ?? '',
        date: e.event_timestamp,
        category: e.channel ?? e.event_type,
        importance: e.event_type === 'milestone' ? 'high' : 'medium',
        metadata: { status: e.status, channel: e.channel, sentiment: e.sentiment, score: e.score, ...(e.metadata ?? {}) },
      })
    }
    for (const n of notes.data ?? []) {
      events.push({
        id: `note_${n.id}`,
        type: 'note',
        title: `Note (${n.note_type ?? 'general'})`,
        description: String(n.content ?? '').slice(0, 400),
        date: n.created_at,
        category: 'note',
        importance: 'low',
        metadata: {},
      })
    }
    for (const m of emails.data ?? []) {
      events.push({
        id: `email_${m.id}`,
        type: 'email',
        title: `${m.is_inbound ? 'Received' : 'Sent'} email: ${m.subject ?? '(no subject)'}`,
        description: String(m.body_text ?? '').slice(0, 300),
        date: m.sent_at ?? m.created_at,
        category: 'email',
        importance: m.replied_at ? 'high' : 'medium',
        metadata: {
          direction: m.is_inbound ? 'inbound' : 'outbound',
          status: m.status,
          opened: !!m.opened_at,
          clicked: !!m.clicked_at,
          replied: !!m.replied_at,
        },
      })
    }
  }

  if (Array.isArray(options?.events)) {
    options.events.forEach((e: any, i: number) => {
      if (!e || !e.date) return
      events.push({
        id: String(e.id ?? `supplied_${i}`),
        type: e.type ?? 'event',
        title: e.title ?? 'Event',
        description: String(e.description ?? '').slice(0, 400),
        date: e.date,
        category: e.category ?? e.type ?? 'event',
        importance: e.importance ?? 'medium',
        metadata: e.metadata ?? {},
      })
    })
  }

  return events
    .filter((e) => !Number.isNaN(new Date(e.date).getTime()))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    .slice(-limit)
}

const TIMELINE_SCHEMA = {
  type: 'object',
  properties: {
    milestones: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'An id from the supplied events.' },
          milestoneType: { type: 'string', enum: ['critical', 'major'] },
        },
        required: ['eventId', 'milestoneType'],
      },
    },
    phases: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          eventIds: { type: 'array', items: { type: 'string' }, description: 'Ids from the supplied events, in order.' },
          characteristics: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'eventIds', 'characteristics'],
      },
    },
    predictions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'e.g. next_interaction, stall_risk.' },
          description: { type: 'string' },
          predictedDate: { type: ['string', 'null'], description: 'ISO date, or null.' },
          confidence: { type: 'number', description: '0 to 1; low when there are few events.' },
          factors: { type: 'array', items: { type: 'string' }, description: 'Supplied events or patterns the prediction rests on.' },
        },
        required: ['type', 'description', 'predictedDate', 'confidence', 'factors'],
      },
    },
    summary: {
      type: 'object',
      properties: {
        mostActivePeriod: { type: 'string' },
        overallTrend: { type: 'string', enum: ['warming', 'steady', 'cooling', 'stalled', 'unknown'] },
        insights: { type: 'array', items: { type: 'string' } },
      },
      required: ['mostActivePeriod', 'overallTrend', 'insights'],
    },
  },
  required: ['milestones', 'phases', 'predictions', 'summary'],
}

async function generateAiTimeline(entityId: string, entityType: string | undefined, events: any[]) {
  const type = entityType || 'contact'
  const base = {
    entityId,
    entityType: type,
    events,
    milestones: [] as any[],
    phases: [] as any[],
    predictions: [] as any[],
    summary: {} as Record<string, any>,
    generatedAt: new Date().toISOString(),
  }

  // No real events: say so instead of inventing a history.
  if (events.length === 0) {
    base.summary = {
      totalEvents: 0,
      dateRange: {},
      mostActivePeriod: '',
      keyMetrics: {},
      overallTrend: 'unknown',
      insights: ['No recorded activity was found for this record yet.'],
    }
    return base
  }

  const times = events.map((e) => new Date(e.date).getTime())
  const intervals = times.slice(1).map((t, i) => t - times[i])
  const avgIntervalDays = intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length / 86400000 : null
  const stats = {
    totalEvents: events.length,
    firstEvent: new Date(times[0]).toISOString(),
    lastEvent: new Date(times[times.length - 1]).toISOString(),
    averageDaysBetweenEvents: avgIntervalDays === null ? null : Math.round(avgIntervalDays * 10) / 10,
    daysSinceLastEvent: Math.round((Date.now() - times[times.length - 1]) / 86400000),
  }

  const { data: ai, model, citations } = await createStructured<any>({
    tier: 'default',
    instructions: [
      `You analyze the activity timeline of a CRM ${type} for a solopreneur.`,
      'The events are real records. Do NOT add, change or invent events. Reference events only by the ids supplied.',
      'Pick milestones (critical = deal-defining, major = important steps) only from supplied events; define phases as groups of consecutive supplied events.',
      'Predictions must be extrapolations of the supplied cadence and statuses only (no invented deals, amounts or meetings). With fewer than 4 events, return at most one low-confidence prediction or none.',
      'Insights must be traceable to the supplied events and statistics.',
      `Today's date is ${todayIso()}.`,
    ].join('\n'),
    input: `Statistics (JSON):\n${compact(stats, 2000)}\n\nEvents, oldest first (JSON):\n${compact(events, 30000)}`,
    schema: TIMELINE_SCHEMA,
    schemaName: 'timeline_analysis',
    maxOutputTokens: 2500,
  })

  const byId = new Map(events.map((e) => [String(e.id), e]))
  base.milestones = ai.milestones
    .filter((m: any) => byId.has(String(m.eventId)))
    .map((m: any) => ({ ...byId.get(String(m.eventId)), milestoneType: m.milestoneType }))
  base.phases = ai.phases
    .map((p: any) => {
      const phaseEvents = p.eventIds.map((id: string) => byId.get(String(id))).filter(Boolean) as any[]
      return {
        name: p.name,
        startDate: phaseEvents[0]?.date ?? null,
        endDate: phaseEvents[phaseEvents.length - 1]?.date ?? null,
        events: phaseEvents,
        characteristics: p.characteristics,
      }
    })
    .filter((p: any) => p.events.length > 0)
  base.predictions = ai.predictions
  base.summary = {
    totalEvents: events.length,
    dateRange: { start: stats.firstEvent, end: stats.lastEvent },
    mostActivePeriod: ai.summary.mostActivePeriod,
    keyMetrics: {
      averageDaysBetweenEvents: stats.averageDaysBetweenEvents,
      daysSinceLastEvent: stats.daysSinceLastEvent,
    },
    overallTrend: ai.summary.overallTrend,
    insights: ai.summary.insights,
    model,
    citations,
  }
  return base
}
