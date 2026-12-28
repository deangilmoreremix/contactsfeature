/**
 * playbooks-ai: generate a sales playbook for one of the caller's contacts or deals.
 * Body: { contactId?, dealId? }
 * Response: { contactId?, dealId?, top_scripts[], objections[], followups[], summary }
 * Contact/deal rows are read with the caller's JWT (RLS applies).
 */
const { withAiAuth } = require('./_auth');
const { getUserClient } = require('./_supabaseClient');
const { parseBody, clean, contactSummary, generateJson, json, errorResponse, AiError, strArr } = require('./_aiJson');

const handler = async (event) => {
  try {
    const body = parseBody(event);
    const contactId = clean(body.contactId, 80);
    const dealId = clean(body.dealId, 80);
    if (!contactId && !dealId) throw new AiError(400, 'contactId or dealId is required');

    const supabase = getUserClient(event.headers?.authorization || event.headers?.Authorization);

    let deal = null;
    let resolvedContactId = contactId;
    if (dealId) {
      const { data, error } = await supabase.from('cf_deals').select('*').eq('id', dealId).maybeSingle();
      if (error) throw new AiError(500, 'Could not load deal', error);
      if (!data) throw new AiError(404, 'Deal not found');
      deal = data;
      resolvedContactId = resolvedContactId || data.contact_id || data.contactId || '';
    }

    let contact = null;
    if (resolvedContactId) {
      const { data, error } = await supabase.from('cf_contacts').select('*').eq('id', resolvedContactId).maybeSingle();
      if (error) throw new AiError(500, 'Could not load contact', error);
      if (!data) throw new AiError(404, 'Contact not found');
      contact = contactSummary(data);
    }

    const dealInfo = deal
      ? { stage: clean(deal.stage, 60), value: Number(deal.value) || 0, riskScore: Number(deal.risk_score) || 0, daysSinceReply: Number(deal.days_since_reply) || 0 }
      : null;

    const result = await generateJson({
      instructions:
        'You are a sales coach building a practical playbook. Base it only on the contact and deal data provided; ' +
        'do not invent history. Respond with JSON only.',
      input:
        `Contact: ${JSON.stringify(contact)}\nDeal: ${JSON.stringify(dealInfo)}\n\n` +
        'Return JSON: {"top_scripts": string[] (up to 4 short call/email openers), ' +
        '"objections": string[] (up to 5 "Objection -> response"), "followups": string[] (up to 5 timed follow-up steps), ' +
        '"summary": string (2-3 sentences)}.',
      maxOutputTokens: 1800,
    });

    return json(200, {
      contactId: resolvedContactId || undefined,
      dealId: dealId || undefined,
      top_scripts: strArr(result.top_scripts, 4),
      objections: strArr(result.objections, 5),
      followups: strArr(result.followups, 5),
      summary: typeof result.summary === 'string' ? result.summary : '',
    });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
