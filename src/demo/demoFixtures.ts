/**
 * Demo fixtures
 *
 * Canned data used ONLY for demo/sample contacts (isMockData / dataSource === 'mock' /
 * createdBy === 'demo'). Real contacts always call the live Responses API and surface errors.
 * Keeping demo data in one place lets the product demo work offline and with no API key,
 * without scattering fake data through feature components.
 */

import { isMockContact } from '../utils/mockDataDetection';

export interface DemoContactLike {
  id?: string;
  name: string;
  firstName?: string;
  lastName?: string;
  title?: string;
  company?: string;
  industry?: string;
  email?: string;
  phone?: string;
  isMockData?: boolean;
  dataSource?: string;
  createdBy?: string;
  isExample?: boolean;
}

/** True for demo/sample contacts. Safe to call with any contact-shaped object. */
export const isDemoContact = (contact: DemoContactLike | null | undefined): boolean =>
  !!contact && isMockContact(contact as never).isMockData;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const first = (c: DemoContactLike) => c.firstName || c.name.split(' ')[0] || c.name;
const company = (c: DemoContactLike) => c.company || 'the company';

export const demoDelay = (ms = 1200) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/* ---------------------------------------------------------------- web search */

export interface DemoWebSearchResult {
  content: string;
  citations: Array<{ type: 'url_citation'; startIndex: number; endIndex: number; url: string; title: string }>;
  sources: Array<{ url: string; title: string; domain: string }>;
  searchMetadata: { query: string; totalSources: number; searchTime: number; modelUsed: string };
}

export function demoWebSearch(query: string, contact?: DemoContactLike): DemoWebSearchResult {
  const contactName = contact?.name ?? 'the contact';
  const companyName = contact?.company ?? 'the company';
  const domain = `${slug(companyName)}.com`;
  const sources = [
    { url: `https://www.${domain}/about`, title: `${companyName} - About Us`, domain },
    { url: `https://linkedin.com/company/${slug(companyName)}`, title: `${companyName} - LinkedIn Company Page`, domain: 'linkedin.com' },
    { url: `https://www.crunchbase.com/organization/${slug(companyName)}`, title: `${companyName} - Crunchbase Profile`, domain: 'crunchbase.com' },
  ];
  const q = query.toLowerCase();
  if (q.includes('news') || q.includes('industry')) {
    sources.push({ url: `https://www.industrynews.com/${slug(companyName)}`, title: `${companyName} Industry News & Updates`, domain: 'industrynews.com' });
  }

  const body = q.includes('predict') || q.includes('future')
    ? `Based on current industry trends and company analysis for ${contactName} at ${companyName}, likely upcoming events:\n\n1. **Product launch**: ${companyName} is expected to announce new features next quarter.\n2. **Industry conference**: likely attendance at major conferences, creating networking opportunities.\n3. **Budget planning cycle**: mid-year planning makes the next quarter a good time for strategic discussions.\n4. **Leadership changes**: possible executive movement creating new decision-makers.\n\nRecommended next steps: schedule a strategic discussion within two weeks and monitor industry news.`
    : `Research summary for ${contactName} at ${companyName} (demo data):\n\n${companyName} has shown steady growth and is expanding its market presence. ${contactName} appears to hold meaningful influence over vendor and technology decisions. Industry context is positive, with growing demand for the company's segment.`;

  return {
    content: `${body}\n\nSources:\n${sources.map((s, i) => `${i + 1}. ${s.url}`).join('\n')}`,
    citations: sources.map((s, i) => ({ type: 'url_citation' as const, startIndex: i * 100, endIndex: i * 100 + 10, url: s.url, title: s.title })),
    sources,
    searchMetadata: { query, totalSources: sources.length, searchTime: 120, modelUsed: 'demo' },
  };
}

/* ---------------------------------------------------------------- enrichment */

export function demoEnrichment(contact: DemoContactLike, opts: { withSocial?: boolean } = {}) {
  const handle = `${slug(contact.firstName ?? first(contact))}${slug(contact.lastName ?? '')}`;
  return {
    firstName: contact.firstName,
    lastName: contact.lastName,
    email: contact.email,
    company: contact.company,
    phone: contact.phone || '+1 555 0100',
    industry: contact.industry || 'Technology',
    notes: 'AI Web Research (demo): found professional profile information and recent company activity.',
    confidence: 91,
    ...(opts.withSocial !== false
      ? { socialProfiles: { linkedin: `https://linkedin.com/in/${handle}`, twitter: `https://twitter.com/${handle}` } }
      : {}),
    enrichmentType: 'real_time' as const,
    sources: [{ url: `https://linkedin.com/in/${handle}`, title: `${contact.name} - LinkedIn` }],
  };
}

/* ----------------------------------------------------------------- analytics */

/** Deterministic sample activity rows spanning ~6 months so the demo charts are populated. */
export function demoActivities(contact: DemoContactLike, now: Date = new Date()) {
  const types = ['email_sent', 'call_completed', 'email_received', 'meeting_scheduled', 'sms_sent', 'email_sent'];
  const seed = (contact.id ?? contact.name).split('').reduce((a, c) => a + c.charCodeAt(0), 0) % 5;
  const rows = [] as Array<{ id: string; activity_type: string; created_at: string; description: string; metadata: Record<string, unknown> }>;
  for (let i = 0; i < 44; i += 1) {
    const daysAgo = i * 4 + ((i + seed) % 3);
    rows.push({
      id: `demo-activity-${i}`,
      activity_type: types[i % types.length] as string,
      created_at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
      description: 'Demo activity',
      metadata: {},
    });
  }
  return rows;
}

export const demoPredictions = () => ({
  predictions: [
    { predictionType: 'conversion' as const, value: 78, confidence: 85, timeframe: 'Next 30 days',
      reasoning: ['Strong engagement patterns observed', 'Positive response to recent communications', 'Company growth indicators align with our solution'] },
    { predictionType: 'response_time' as const, value: 2.8, confidence: 72, timeframe: 'Next interaction',
      reasoning: ['Historical response time average: 3.2 hours', 'Recent activity suggests improved responsiveness', 'Optimal contact time: Tuesday 2-4 PM'] },
    { predictionType: 'engagement' as const, value: 92, confidence: 88, timeframe: 'Next quarter',
      reasoning: ['Consistent interaction patterns', 'Multiple touchpoints established', 'Industry trends favor increased engagement'] },
  ],
  riskAssessment: {
    overallRisk: 'low' as const,
    riskScore: 24,
    riskFactors: [{ factor: 'Single-threaded relationship', impact: 'medium' as const, description: 'Only one stakeholder is engaged so far.' }],
    opportunities: [
      { opportunity: 'Expansion to adjacent teams', potential: 'high' as const, description: 'The contact has mentioned other teams with similar needs.' },
      { opportunity: 'Multi-year agreement', potential: 'medium' as const, description: 'Budget cycle timing favors a longer commitment.' },
    ],
    recommendations: ['Introduce a second stakeholder', 'Share a relevant case study', 'Propose a short pilot'],
  },
});

/* ------------------------------------------------------------ communication */

export interface DemoCommunication {
  id: string;
  type: 'email' | 'call' | 'sms' | 'video' | 'social' | 'meeting';
  direction: 'inbound' | 'outbound';
  subject?: string;
  content: string;
  timestamp: string;
  status: 'sent' | 'delivered' | 'read' | 'replied' | 'failed';
  participants?: string[];
  attachments?: string[];
  platform?: string;
}

export const demoCommunications = (): DemoCommunication[] => [
  { id: 'demo-1', type: 'email', direction: 'outbound', subject: 'Enterprise Solution Demo Follow-up',
    content: 'Thank you for attending our demo yesterday. I wanted to follow up on the questions you raised about integration capabilities...',
    timestamp: '2024-01-25T14:30:00Z', status: 'read', attachments: ['Integration Guide.pdf', 'Pricing Sheet.xlsx'] },
  { id: 'demo-2', type: 'call', direction: 'outbound', content: '15-minute discovery call to understand current pain points and business requirements',
    timestamp: '2024-01-22T11:00:00Z', status: 'delivered', participants: ['Jane Doe', 'Sales Rep'] },
  { id: 'demo-3', type: 'email', direction: 'inbound', subject: 'Re: Enterprise Solution Demo Follow-up',
    content: "Thanks for the detailed information. We're particularly interested in the API integration features. Could we schedule a technical deep-dive?",
    timestamp: '2024-01-25T16:45:00Z', status: 'delivered' },
  { id: 'demo-4', type: 'sms', direction: 'outbound', content: 'Hi Jane, just wanted to confirm our call tomorrow at 2 PM. Looking forward to discussing your requirements!',
    timestamp: '2024-01-24T10:15:00Z', status: 'read' },
  { id: 'demo-5', type: 'social', direction: 'outbound', content: 'Connected on LinkedIn and shared relevant industry insights',
    timestamp: '2024-01-20T09:30:00Z', status: 'delivered', platform: 'LinkedIn' },
];

export type DemoGeneratedKind = 'email' | 'sms' | 'call' | 'meeting' | 'proposal' | 'strategy';

export function demoGeneratedContent(kind: DemoGeneratedKind, contact: DemoContactLike): { subject?: string; body: string } {
  const name = first(contact);
  const co = company(contact);
  switch (kind) {
    case 'email':
      return { subject: `Following up on ${co}`, body: `Hi ${name},\n\nI wanted to follow up on our recent conversation about ${co}'s priorities. I have a couple of ideas that could help and would love to share them.\n\nWould you have 20 minutes this week?\n\nBest regards` };
    case 'sms':
      return { body: `Hi ${name}, following up on our conversation. Do you have 15 minutes this week for a quick call?` };
    case 'call':
      return { body: `Opener: "Hi ${name}, thanks for making time."\n\nTalking points:\n- Recent developments at ${co}\n- How teams like yours reduce manual work\n- Next-quarter priorities\n\nDiscovery questions:\n- What is the biggest blocker today?\n- Who else is involved in the decision?\n\nNext step: book a 30-minute working session.` };
    case 'meeting':
      return { subject: `Meeting request: ${co} discussion`, body: `Hi ${name},\n\nI'd like to schedule a brief call to discuss how we can help ${co}. Please let me know a few times that work for you, or share a link to your calendar.\n\nLooking forward to it.\n\nBest regards` };
    case 'proposal':
      return { subject: `Proposal for ${co}`, body: `Hi ${name},\n\nThank you for the time discussing ${co}'s challenges. Based on our conversation I've outlined a tailored proposal covering scope, timeline and expected outcomes.\n\nI'd be happy to walk through it together at your convenience.\n\nBest regards` };
    case 'strategy':
    default:
      return { body: `Communication strategy for ${name} (demo)\n\nChannels & cadence: email weekly, one call every two weeks, light LinkedIn engagement.\nTone: professional, concise, consultative.\nMessaging angles: efficiency gains, risk reduction, peer proof points.\nTiming: Tuesday-Thursday mornings.` };
  }
}

/* --------------------------------------------------------------- automation */

export const demoAutomations = (): Array<Record<string, any>> => [
  { id: 'demo-auto-1', name: 'New Lead Welcome Sequence', description: 'Automated welcome series for new leads with educational content',
    trigger: 'Contact created with status "lead"', isActive: true, lastTriggered: '2024-01-20T10:30:00Z', triggerCount: 15, successRate: 78,
    category: 'Lead Nurturing', tags: ['welcome', 'onboarding'], createdAt: '2024-01-15T09:00:00Z', updatedAt: '2024-01-20T10:30:00Z',
    actions: [
      { id: 'a-1-1', type: 'email', description: 'Send welcome email', template: 'Welcome Template', isActive: true },
      { id: 'a-1-2', type: 'wait', description: 'Wait 2 days', delay: '2 days', isActive: true },
      { id: 'a-1-3', type: 'email', description: 'Send educational content', template: 'Education Template', isActive: true },
      { id: 'a-1-4', type: 'wait', description: 'Wait 3 days', delay: '3 days', isActive: true },
      { id: 'a-1-5', type: 'task', description: 'Schedule follow-up call', isActive: true },
    ] },
  { id: 'demo-auto-2', name: 'High-Value Prospect Nurturing', description: 'Intensive follow-up sequence for high-value prospects',
    trigger: 'AI score > 80 and interest level = "hot"', isActive: true, lastTriggered: '2024-01-25T14:15:00Z', triggerCount: 8, successRate: 92,
    category: 'Sales Acceleration', tags: ['priority', 'high-value'], createdAt: '2024-01-10T11:00:00Z', updatedAt: '2024-01-25T14:15:00Z',
    actions: [
      { id: 'a-2-1', type: 'task', description: 'Schedule immediate call', isActive: true },
      { id: 'a-2-2', type: 'email', description: 'Send personalized proposal', template: 'Proposal Template', isActive: true },
      { id: 'a-2-3', type: 'wait', description: 'Wait 1 day', delay: '1 day', isActive: true },
      { id: 'a-2-4', type: 'call', description: 'Follow-up call reminder', isActive: true },
      { id: 'a-2-5', type: 'tag', description: 'Add "Priority" tag', isActive: true },
    ] },
];

export const demoAutomationSuggestions = (contact: DemoContactLike) => {
  const createdAt = new Date().toISOString();
  const co = company(contact);
  return [
    { id: 'demo-suggestion-1', title: 'Company News Monitoring', type: 'new_rule', priority: 'high', confidence: 92,
      description: `Monitor ${co} for news and automatically send personalized updates to ${first(contact)}`,
      estimatedImpact: { efficiency: 35, coverage: 1, timesSaved: 2.5 },
      reasoning: [`Based on ${co}'s industry position, news monitoring would be valuable`, 'Contact has high engagement potential based on profile analysis', 'Automated news alerts would demonstrate thought leadership'], createdAt },
    { id: 'demo-suggestion-2', title: 'Industry Trend Alerts', type: 'optimize_existing', priority: 'medium', confidence: 78,
      description: `Enhance existing nurturing sequence with ${contact.industry || 'industry'} trend updates`,
      estimatedImpact: { efficiency: 25, coverage: 15, timesSaved: 1.8 },
      reasoning: ['Contact works in a dynamic industry requiring trend awareness', 'Current sequence could benefit from industry context', 'Would increase engagement rates'], createdAt },
    { id: 'demo-suggestion-3', title: 'Personalized Content Series', type: 'merge_rules', priority: 'medium', confidence: 85,
      description: 'Combine multiple sequences into a personalized content journey based on contact interests',
      estimatedImpact: { efficiency: 40, coverage: 8, timesSaved: 3.2 },
      reasoning: ['Multiple touchpoints could be streamlined', 'Personalization would improve conversion rates', 'Reduces redundant communications'], createdAt },
  ];
};

export const demoRuleReview = () => ({
  summary: 'Sends a timed sequence of emails and tasks to move the contact toward a conversation (demo review).',
  improvements: ['Add a condition to stop the sequence once the contact replies', 'Shorten the first wait to 1 day for hot leads', 'Personalize the second email with the contact\'s industry'],
});

/* ------------------------------------------------------------------ journey */

export const demoPredictedJourneyEvents = (contactId: string, query: string) => [
  { contact_id: contactId, event_type: 'ai_insight' as const, title: 'Predicted: Company Announcement',
    description: 'Based on industry trends, company likely to announce new product features next quarter',
    event_timestamp: new Date(Date.now() + 30 * 86_400_000).toISOString(), status: 'pending' as const, score: 75, is_predicted: true,
    metadata: { source: 'ai_prediction', demo: true, research_query: query } },
  { contact_id: contactId, event_type: 'milestone' as const, title: 'Predicted: Budget Planning',
    description: 'Industry analysis suggests the next budget planning cycle is approaching',
    event_timestamp: new Date(Date.now() + 60 * 86_400_000).toISOString(), status: 'pending' as const, is_predicted: true,
    metadata: { source: 'ai_prediction', demo: true } },
  { contact_id: contactId, event_type: 'interaction' as const, title: 'Predicted: Follow-up Touchpoint',
    description: 'Optimal timing for a relationship-building interaction based on engagement patterns',
    event_timestamp: new Date(Date.now() + 14 * 86_400_000).toISOString(), status: 'pending' as const, channel: 'email', sentiment: 'neutral' as const,
    is_predicted: true, metadata: { source: 'ai_prediction', demo: true } },
];

/* ------------------------------------------------------ orchestrator results */

/** Result objects matching the shapes the orchestrator's real (structured) calls return. */
export function demoOrchestratorResult(type: string, contact: DemoContactLike): any {
  switch (type) {
    case 'contact_scoring':
      return {
        score: 82,
        breakdown: { fitScore: 85, engagementScore: 78, conversionProbability: 80, urgencyScore: 74 },
        reasoning: ['Strong professional background in target industry', `${company(contact)} shows growth signals`, 'High engagement potential based on role'],
        recommendations: ['Schedule discovery call within 48 hours', 'Prepare a customized value proposition'],
        nextBestActions: ['Send personalized introduction email', 'Connect on LinkedIn'],
      };
    case 'insights_generation':
      return {
        insights: [
          { type: 'opportunity', title: 'High-value opportunity identified', description: `${first(contact)} shows strong interest in efficiency solutions`, confidence: 85, impact: 'high', category: 'Sales Opportunity', actionable: true, suggestedActions: ['Schedule product demo', 'Share case studies'], dataPoints: ['Recent industry trends', 'Company growth signals'] },
          { type: 'recommendation', title: 'Timing optimization suggested', description: 'Engagement is highest mid-week mornings', confidence: 78, impact: 'medium', category: 'Outreach', actionable: true, suggestedActions: ['Send outreach Tuesday-Thursday before noon'], dataPoints: ['Historical response patterns'] },
          { type: 'risk', title: 'Single point of contact', description: 'Relationship depends on one stakeholder', confidence: 70, impact: 'medium', category: 'Relationship', actionable: true, suggestedActions: ['Identify and engage a second stakeholder'], dataPoints: ['Contact map'] },
        ],
      };
    case 'contact_enrichment':
      return {
        phone: contact.phone ?? '+1 555 0100',
        socialProfiles: { linkedin: `https://linkedin.com/in/${slug(contact.name)}` },
        industry: contact.industry ?? 'Technology',
        location: { city: 'Austin', state: 'TX', country: 'US' },
        bio: `${contact.name} is a ${contact.title ?? 'professional'} at ${company(contact)} (demo data).`,
        notes: 'Demo enrichment data.',
      };
    default:
      return { summary: `Demo result for ${type}`, contact: contact.name };
  }
}
