/**
 * openai-email-template: AI-written email for a contact.
 * Body: { contact, purpose, templateType?: 'professional' | 'creative' | ... }
 * Response: { subject, body, provider }
 */
const { withAiAuth } = require('./_auth');
const { parseBody, contactSummary, clean, generateJson, json, errorResponse, AiError } = require('./_aiJson');

const handler = async (event) => {
  try {
    const body = parseBody(event);
    const contact = contactSummary(body.contact);
    const purpose = clean(body.purpose, 200);
    const templateType = clean(body.templateType, 40) || 'professional';
    if (!purpose) throw new AiError(400, 'purpose is required');
    if (!contact.name && !contact.email) throw new AiError(400, 'contact with a name or email is required');

    const result = await generateJson({
      instructions:
        'You write concise, human sales emails. Use only facts present in the contact data; never invent ' +
        'achievements, mutual connections or numbers. Leave the sender signature as "[Your Name]". Respond with JSON only.',
      input:
        `Contact:\n${JSON.stringify(contact)}\nPurpose: ${purpose}\nStyle: ${templateType}\n\n` +
        'Return JSON: {"subject": string, "body": string}. Body is 3-6 sentences with one clear next step.',
      maxOutputTokens: 1200,
    });

    const subject = clean(result.subject, 200);
    const text = typeof result.body === 'string' ? result.body.trim() : '';
    if (!subject || !text) throw new AiError(502, 'AI returned an incomplete email');
    return json(200, { subject, body: text, provider: 'openai' });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
