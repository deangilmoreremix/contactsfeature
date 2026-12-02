/**
 * Demo-mode support for netlify functions (backend counterpart of src/demo).
 * A request is a demo request ONLY when the client explicitly says so (body.demo === true)
 * or sends a contact flagged isMockData / dataSource==='mock' / createdBy==='demo'.
 * Demo requests never touch the database or OpenAI and the response is flagged `demo: true`.
 * Real requests never reach this module's fixtures.
 */

function isDemoRequest(body) {
  if (!body || typeof body !== 'object') return false;
  if (body.demo === true) return true;
  const c = body.contact;
  return !!(c && typeof c === 'object' && (c.isMockData === true || c.dataSource === 'mock' || c.createdBy === 'demo'));
}

function demoNames(body) {
  const c = (body && body.contact) || {};
  return { name: c.name || c.firstName || 'there', company: c.company || 'your company', title: c.title || '' };
}

const DEMO_BUILDERS = {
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
};

/** Returns a demo response body for the function slug, or null when no fixture exists. */
function buildDemoResponse(slug, body) {
  const builder = DEMO_BUILDERS[slug];
  if (!builder) return null;
  return { contactId: (body && body.contactId) || 'demo', ...builder(demoNames(body), body || {}), demo: true };
}

module.exports = { isDemoRequest, buildDemoResponse };
