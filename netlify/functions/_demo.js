/**
 * Demo-mode support for netlify functions (backend counterpart of src/demo).
 *
 * A request is a demo request ONLY when the client explicitly says so (body.demo === true)
 * or sends a contact/contactData/deal/recipient snapshot flagged isMockData / dataSource==='mock' /
 * createdBy==='demo'. Demo requests never touch the database or OpenAI, and every demo
 * response is flagged `demo: true` (top level, and inside `data` for wrapped responses).
 * Real requests never reach this module's fixtures: handlers call isDemoRequest() first and
 * otherwise run the real path, which throws on failure instead of falling back to demo data.
 */

const DEMO_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Content-Type': 'application/json',
};

function isMockSnapshot(c) {
  return !!(c && typeof c === 'object' && (c.isMockData === true || c.dataSource === 'mock' || c.createdBy === 'demo'));
}

function isDemoRequest(body) {
  if (!body || typeof body !== 'object') return false;
  if (body.demo === true) return true;
  return isMockSnapshot(body.contact) || isMockSnapshot(body.contactData) || isMockSnapshot(body.deal) || isMockSnapshot(body.recipient);
}

/** Parses event.body (string or object) without throwing; returns null when it is not a JSON object. */
function parseEventBody(event) {
  const raw = event && event.body;
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function demoNames(body) {
  const c = (body && (body.contact || body.deal || body.recipient)) || {};
  const company = c.company || (body && body.deal && body.deal.name) || 'your company';
  return {
    name: c.name || c.firstName || 'there',
    company,
    title: c.title || '',
    industry: c.industry || 'your industry',
  };
}

const iso = (daysFromNow = 0) => new Date(Date.now() + daysFromNow * 86400000).toISOString();

/** Fixtures whose `data` is wrapped as { success, data, provider, timestamp } like the real function. */
const WRAPPED_BUILDERS = {
  'discovery-questions': ({ company }, body) => ({
    questions: [
      { category: 'Current Situation & Pain Points', question: `How does ${company} handle this process today?`, rationale: 'Establishes the baseline and surfaces pain (demo data).', priority: 'high' },
      { category: 'Desired Outcomes & Success Criteria', question: 'What would a successful outcome look like in six months?', rationale: 'Defines measurable success criteria (demo data).', priority: 'high' },
      { category: 'Decision Process & Timeline', question: 'Who else is involved in evaluating a solution, and by when?', rationale: 'Maps stakeholders and timeline (demo data).', priority: 'medium' },
      { category: 'Budget & Resources', question: 'Is budget already allocated for this initiative?', rationale: 'Qualifies financial readiness (demo data).', priority: 'medium' },
      { category: 'Competition & Alternatives', question: 'Which other options are you considering?', rationale: 'Reveals competitive context (demo data).', priority: 'low' },
    ],
    questionType: (body && body.questionType) || 'comprehensive',
    meetingContext: (body && body.meetingContext) || null,
    generated: iso(),
  }),
  'communication-optimization': (_n, body) => ({
    optimalTiming: { bestDay: 'Tuesday', bestTime: '10:00', timezone: 'America/New_York' },
    communicationStyle: { tone: 'professional', frequency: 'weekly', approach: 'consultative' },
    channelPreferences: { primary: 'email', secondary: 'phone', avoid: ['sms'] },
    engagementPatterns: { peakHours: ['9-11', '14-16'], responseTime: '24h', preferences: ['short emails', 'clear next step'] },
    recommendations: ['Demo data: send a concise email on Tuesday morning', 'Demo data: follow up within 48 hours'],
    nextSteps: ['Demo data: immediate - send intro email', 'Demo data: short term - schedule a call', 'Demo data: long term - share a case study'],
    optimizationType: (body && body.optimizationType) || 'comprehensive',
    analyzed: iso(),
  }),
  'deal-health-analysis': (_n, body) => ({
    healthScore: 72,
    riskLevel: 'medium',
    healthIndicators: [
      { metric: 'Engagement', value: 78, status: 'good', trend: 'stable' },
      { metric: 'Stakeholder coverage', value: 55, status: 'warning', trend: 'declining' },
      { metric: 'Momentum', value: 68, status: 'good', trend: 'improving' },
    ],
    riskFactors: [{ factor: 'Demo data: single-threaded relationship', severity: 'medium', probability: 0.4, mitigation: 'Engage a second stakeholder' }],
    recommendations: ['Demo data: multi-thread the account', 'Demo data: confirm the decision timeline'],
    nextActions: [{ action: 'Demo data: schedule an executive check-in', priority: 'high', timeline: 'This week', owner: 'Sales rep' }],
    healthTrends: ['Demo data: engagement steady over 30 days'],
    analysisDepth: (body && body.analysisDepth) || 'comprehensive',
    analyzed: iso(),
  }),
  'lead-nurturing': (_n, body) => ({
    nurtureSequence: [
      { week: 1, theme: 'Awareness', contentType: 'email', objective: 'Introduce value (demo data)', callToAction: 'Reply with interest', successCriteria: ['Email opened'] },
      { week: 2, theme: 'Proof', contentType: 'case_study', objective: 'Build credibility (demo data)', callToAction: 'Read the case study', successCriteria: ['Link clicked'] },
      { week: 4, theme: 'Next step', contentType: 'demo', objective: 'Book a walkthrough (demo data)', callToAction: 'Book a demo', successCriteria: ['Meeting booked'] },
    ],
    contentCalendar: [
      { date: iso(2), content: 'Demo data: intro email', channel: 'email', purpose: 'awareness' },
      { date: iso(9), content: 'Demo data: case study share', channel: 'email', purpose: 'consideration' },
    ],
    engagementTriggers: ['Demo data: pricing page visit', 'Demo data: email reply'],
    successMetrics: ['Demo data: reply rate above 10%', 'Demo data: meeting booked'],
    personalizationStrategy: 'Demo data: reference industry and role in every touch.',
    nurtureStrategy: (body && body.nurtureStrategy) || 'comprehensive',
    timeframe: (body && body.timeframe) || '90d',
    generated: iso(),
  }),
  'adaptive-playbook': ({ company }, body) => ({
    strategy: { name: 'Consultative value selling (demo data)', description: `A staged plan to progress ${company} from prospect to proposal.`, confidence: 0.8, rationale: 'Demo data: balanced approach for a mid-funnel contact.' },
    phases: [
      {
        id: 'phase-1', name: 'Discovery & Research', timeline: 'Week 1-2',
        objectives: ['Understand priorities', 'Map stakeholders'],
        tactics: [{ id: 'tactic-1', name: 'Discovery call', description: 'Run a structured discovery call (demo data).', priority: 'high', estimatedEffort: '2-3 hours', successMetrics: ['Call held'], dependencies: [] }],
        milestones: [{ id: 'milestone-1', name: 'Discovery complete', description: 'Pain points documented (demo data).', dueDate: iso(14), owner: 'Sales Rep', status: 'pending' }],
      },
    ],
    riskMitigation: [{ risk: 'Demo data: stalled decision', probability: 0.3, impact: 'Medium', mitigation: 'Agree on a mutual action plan' }],
    successIndicators: [{ metric: 'Engagement Score', target: '85%', current: '72%', status: 'on_track' }],
    competitivePositioning: { strengths: ['Demo data: fast setup'], weaknesses: [], differentiation: ['Demo data: built-in AI SDR'], winThemes: ['Demo data: time to value'] },
    recommendedActions: ['Demo data: book discovery call'],
    automationSequence: [], triggers: [], conditions: [], successMetrics: [], fallbackActions: [],
    currentStage: (body && body.currentStage) || 'prospect',
    automationType: (body && body.automationType) || 'comprehensive',
    generated: iso(),
  }),
  'sales-forecasting': (_n, body) => ({
    conversionProbability: 64,
    expectedValue: { amount: 24000, currency: 'USD', confidence: 60 },
    timeline: { estimatedClose: iso(45), milestones: ['Demo data: discovery', 'Demo data: proposal', 'Demo data: close'] },
    optimalActions: [{ action: 'Demo data: send a tailored proposal', timing: 'Within 3 days', priority: 'high', expectedImpact: 'Raises close probability' }],
    riskFactors: ['Demo data: budget not confirmed'],
    confidence: 60,
    recommendations: ['Demo data: confirm budget owner'],
    predictionType: (body && body.predictionType) || 'conversion',
    timeframe: (body && body.timeframe) || '90d',
    forecasted: iso(),
  }),
  'email-analyzer': (_n, body) => ({
    sentiment: { score: 0.4, label: 'positive', confidence: 70 },
    engagement: { score: 68, potential: 'medium', factors: ['Demo data: clear call to action', 'Demo data: personalized opening'] },
    improvements: ['Demo data: shorten the subject line', 'Demo data: lead with the benefit'],
    recommendations: ['Demo data: send mid-week mornings'],
    response_strategy: { approach: 'consultative', timing: '24h', tone: 'friendly' },
    analysisType: (body && body.analysisType) || 'comprehensive',
    analyzed: iso(),
  }),
  'email-composer': ({ name, company }, body) => ({
    subject: `Quick idea for ${company}`,
    body: `Hi ${name},\n\n[Demo content] I noticed ${company} is growing. Teams like yours use SmartCRM to cut follow-up time in half. Worth a 15-minute chat this week?\n\nBest,\n[Your name]`,
    tone: (body && body.tone) || 'professional',
    type: (body && body.type) || 'introduction',
    generated: iso(),
  }),
  'ai-insights': ({ company }, body) => ({
    insights: [
      { type: 'opportunity', title: 'Expansion potential (demo data)', description: `${company} shows buying signals worth a follow-up.`, confidence: 70, impact: 'high', actionable: true, suggestedActions: ['Send a tailored email', 'Book a call'], dataPoints: ['Demo data'] },
      { type: 'recommendation', title: 'Re-engage this week (demo data)', description: 'A short check-in keeps momentum.', confidence: 65, impact: 'medium', actionable: true, suggestedActions: ['Send a check-in'], dataPoints: ['Demo data'] },
    ],
    insightTypes: (body && Array.isArray(body.insightTypes) && body.insightTypes) || ['opportunity', 'recommendation'],
    generated: iso(),
  }),
};

/** Fixtures returned flat (the real function returns the fields at the top level). */
const FLAT_BUILDERS = {
  'cold-email-sdr': ({ name, company }) => ({
    subject: `Quick idea for ${company}`,
    body: `Hi ${name},\n\n[Demo content] I noticed ${company} is growing. Teams like yours use SmartCRM to cut follow-up time in half. Worth a 15-minute chat this week?\n\nBest,\n[Your name]`,
    sent: false,
  }),
  'follow-up-sdr': ({ name, company }, body) => ({
    subject: `Re: ${company}`,
    body: `Hi ${name},\n\n[Demo content] Following up on my earlier note. Happy to share a short example relevant to ${company} if useful.\n\nBest,\n[Your name]`,
    sent: false,
    followUpNumber: parseInt(body.followUpNumber, 10) || 1,
  }),
  'reactivation-sdr': ({ name, company }) => ({
    subject: `Still relevant, ${name}?`,
    body: `Hi ${name},\n\n[Demo content] It has been a while since we spoke. A lot has changed at SmartCRM that could help ${company}. Open to a quick catch-up?\n\nBest,\n[Your name]`,
    sent: false,
  }),
  'win-back-sdr': ({ name, company }) => ({
    subject: `We would love to have ${company} back`,
    body: `Hi ${name},\n\n[Demo content] We have shipped the improvements customers asked for. Can I offer ${company} a returning-customer incentive?\n\nBest,\n[Your name]`,
    sent: false,
    churnReason: 'Demo data: likely price or missing features',
    winBackOffer: 'Demo data: 20% off the first three months',
  }),
  'discovery-sdr': ({ name, company }) => ({
    research: {
      linkedin: `Demo data: ${name} at ${company}`,
      company: `Demo data: ${company} insights`,
      triggers: ['Demo data: recent hiring', 'Demo data: new product launch'],
    },
    qualification: { score: 7, reasons: ['Demo data: relevant industry', 'Demo data: decision-maker title'] },
    nextActions: ['Demo data: send intro email', 'Demo data: schedule discovery call'],
  }),
  'objection-handler-sdr': ({ name, company }, body) => ({
    objection: body.objection || 'Demo objection',
    response: `[Demo content] I understand the concern, ${name}. Many teams at companies like ${company} felt the same before seeing the ROI.`,
    sent: false,
    confidence: 0.8,
  }),
  'agents-sdk-run': ({ name, company }, body) => {
    const routes = {
      cold_email: 'SDR Cold Email Specialist', follow_up: 'SDR Follow-Up Specialist', objection_handler: 'SDR Objection Handler',
      discovery: 'SDR Discovery Specialist', win_back: 'SDR Win-Back Specialist', reactivation: 'SDR Reactivation Specialist', ae: 'AE Agent',
    };
    const key = routes[body.agent] ? body.agent : 'cold_email';
    const subject = `Quick idea for ${company}`;
    const text = `Hi ${name},\n\n[Demo content] I noticed ${company} is growing. Teams like yours use SmartCRM to cut follow-up time in half. Worth a 15-minute chat this week?\n\nBest,\n[Your name]`;
    return {
      success: true,
      finalOutput: `[Demo content] ${routes[key]} drafted a message for ${name} at ${company}. Nothing was sent or saved.`,
      lastAgent: routes[key],
      drafts: [{ id: 'demo-draft', contactId: body.contactId || 'demo', subject, body: text, status: 'draft', saved: false }],
      trace: {
        demo: true,
        turns: 0,
        agents: ['Triage', routes[key]],
        handoffs: [{ from: 'Triage', to: routes[key] }],
        toolCalls: [],
      },
    };
  },
  'proposal-generator': ({ company }, body) => ({
    proposalType: body.proposalType || 'standard',
    executiveSummary: `[Demo content] A proposal outlining how SmartCRM can help ${company} respond faster and close more deals.`,
    problemStatement: 'Demo data: manual follow-up slows the pipeline and loses warm leads.',
    solution: 'Demo data: AI-assisted outreach, automated follow-ups and deal health tracking.',
    timeline: [{ phase: 'Onboarding', duration: '2 weeks' }, { phase: 'Pilot', duration: '4 weeks' }],
    pricing: [
      { tier: 'Good', price: '$499/mo', features: ['Core CRM', 'Email drafting'] },
      { tier: 'Better', price: '$999/mo', features: ['Everything in Good', 'SDR agents'] },
      { tier: 'Best', price: '$1,999/mo', features: ['Everything in Better', 'Autopilot and analytics'] },
    ],
    caseStudy: 'Demo data: a comparable team cut response time by 50 percent in one quarter.',
    nextSteps: 'Demo data: review the proposal together and agree a start date.',
  }),
  'ai-enrichment': ({ name, company, title, industry }, body) => ({
    contact: { name, company, title, industry: industry === 'your industry' ? '' : industry },
    operation: body.operation || 'enrichment',
    enrichment: {
      summary: `Demo data: ${name} at ${company}`,
      signals: ['Demo data: recent hiring', 'Demo data: product launch'],
    },
    gtmPromptUsed: false,
    enrichedAt: iso(),
  }),
};

function buildDemoBody(slug, body) {
  const safeBody = body || {};
  const names = demoNames(safeBody);
  if (WRAPPED_BUILDERS[slug]) {
    const data = { ...WRAPPED_BUILDERS[slug](names, safeBody), demo: true };
    return { success: true, data, provider: 'demo', model: 'demo', demo: true, timestamp: iso() };
  }
  if (FLAT_BUILDERS[slug]) {
    return { contactId: safeBody.contactId || 'demo', ...FLAT_BUILDERS[slug](names, safeBody), model: 'demo', demo: true };
  }
  return null;
}

/** Returns a demo response body (JSON object) for the function slug, or null when no fixture exists. */
function buildDemoResponse(slug, body) {
  return buildDemoBody(slug, body);
}

/**
 * Full Netlify response for a demo request. With `stream: true` (client sent Accept: text/event-stream)
 * the same payload is delivered as a single SSE `complete` event so streaming panels render it.
 */
function demoResponse(slug, body, opts = {}) {
  const payload = buildDemoBody(slug, body);
  if (!payload) {
    return { statusCode: 501, headers: DEMO_CORS_HEADERS, body: JSON.stringify({ error: `No demo output available for ${slug}`, demo: true }) };
  }
  if (opts.stream) {
    const data = payload.data && payload.success ? payload.data : payload;
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      },
      body: `data: ${JSON.stringify({ type: 'complete', data })}\n\ndata: [DONE]\n\n`,
      isBase64Encoded: false,
    };
  }
  return { statusCode: 200, headers: DEMO_CORS_HEADERS, body: JSON.stringify(payload) };
}

module.exports = { isDemoRequest, parseEventBody, buildDemoResponse, demoResponse };
