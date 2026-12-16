/**
 * contact-research: web-grounded research on a person (replaces the old
 * gemini-contact-research; all AI runs on GPT-5.2).
 * Body: { email } | { firstName, lastName, company? } | { linkedinUrl }
 * Response: ContactEnrichmentData fields + { confidence, sources, provider }
 * Fields are only returned when found in web sources; nothing is guessed.
 */
const { withAiAuth } = require('./_auth');
const {
  parseBody, clean, callResponses, getCitations, json, errorResponse, AiError, num,
} = require('./_aiJson');
const { getResponsesJson } = require('./_responsesText');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function buildQuery(body) {
  const email = clean(body.email, 200);
  const linkedinUrl = clean(body.linkedinUrl, 300);
  const firstName = clean(body.firstName, 80);
  const lastName = clean(body.lastName, 80);
  const company = clean(body.company, 160);

  if (email) {
    if (!EMAIL_RE.test(email)) throw new AiError(400, 'email is not valid');
    return { subject: `the professional who uses the email address ${email}`, email };
  }
  if (linkedinUrl) {
    if (!/^https?:\/\/([a-z]+\.)?linkedin\.com\//i.test(linkedinUrl)) throw new AiError(400, 'linkedinUrl must be a LinkedIn URL');
    return { subject: `the person whose LinkedIn profile is ${linkedinUrl}`, linkedinUrl };
  }
  if (firstName && lastName) {
    return { subject: `${firstName} ${lastName}${company ? ` who works at ${company}` : ''}`, firstName, lastName, company };
  }
  throw new AiError(400, 'Provide email, linkedinUrl, or firstName and lastName');
}

const handler = async (event) => {
  try {
    const body = parseBody(event);
    const q = buildQuery(body);

    const data = await callResponses({
      instructions:
        'You are a research assistant. Use web search to find PUBLIC professional information. ' +
        'Only report facts you found in sources. If you are not sure the sources are about the right person, ' +
        'return empty fields. Never guess. Reply with a single JSON object and nothing else.',
      input:
        `Research ${q.subject}.\nReturn JSON with any of: ` +
        '{"firstName","lastName","title","company","industry","bio","phone","location":{"city","state","country"},' +
        '"socialProfiles":{"linkedin","twitter","website"},"notes","confidence": integer 0-100}. Omit unknown fields.',
      tools: [{ type: 'web_search' }],
      maxOutputTokens: 1800,
    });

    let result;
    try {
      result = getResponsesJson(data);
    } catch (err) {
      throw new AiError(502, 'AI returned an unreadable response', err);
    }

    const sources = getCitations(data).slice(0, 8);
    // Ungrounded answers are capped low so the UI never presents them as verified.
    const reported = num(result.confidence, 0, 100, 0);
    const confidence = sources.length === 0 ? Math.min(reported, 25) : Math.min(reported, 95);

    const out = { ...result, confidence, sources, provider: 'openai' };
    if (q.email) out.email = q.email;
    if (q.linkedinUrl) out.socialProfiles = { ...(out.socialProfiles || {}), linkedin: q.linkedinUrl };
    if (out.firstName || out.lastName) out.name = [out.firstName, out.lastName].filter(Boolean).join(' ');
    return json(200, out);
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
