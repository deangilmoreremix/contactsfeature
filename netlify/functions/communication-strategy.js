/**
 * communication-strategy: AI outreach strategy for a single contact.
 * Body: { contact, recentCommunications?: [{type, direction, subject, date}] }
 * Response: { summary, channels, cadence, messagingAngles, nextSteps, risks }
 */
const { withAiAuth } = require('./_auth');
const { parseBody, contactSummary, clean, generateJson, json, errorResponse, AiError, strArr } = require('./_aiJson');

const handler = async (event) => {
  try {
    const body = parseBody(event);
    const contact = contactSummary(body.contact);
    if (!contact.name && !contact.email) throw new AiError(400, 'contact with a name or email is required');

    const history = (Array.isArray(body.recentCommunications) ? body.recentCommunications : [])
      .slice(0, 15)
      .map((c) => ({
        type: clean(c && c.type, 30),
        direction: clean(c && c.direction, 20),
        subject: clean(c && c.subject, 120),
        date: clean(c && c.date, 40),
      }));

    const result = await generateJson({
      instructions:
        'You are a B2B sales communication strategist. Recommend how to engage this contact using ONLY the data given. ' +
        'Do not invent facts about the person or company. If data is thin, say so in "risks". Respond with JSON only.',
      input:
        `Contact:\n${JSON.stringify(contact)}\n\nRecent communications:\n${JSON.stringify(history)}\n\n` +
        'Return JSON: {"summary": string, ' +
        '"channels": [{"channel": string, "priority": "high"|"medium"|"low", "reason": string}], ' +
        '"cadence": string, "messagingAngles": string[], "nextSteps": string[], "risks": string[]}. ' +
        'At most 4 channels and 5 items per array.',
      maxOutputTokens: 1500,
    });

    const channels = (Array.isArray(result.channels) ? result.channels : [])
      .filter((c) => c && typeof c.channel === 'string' && c.channel.trim())
      .slice(0, 4)
      .map((c) => ({
        channel: clean(c.channel, 60),
        priority: ['high', 'medium', 'low'].includes(c.priority) ? c.priority : 'medium',
        reason: clean(c.reason, 300),
      }));
    const cadence = clean(result.cadence, 500);
    const nextSteps = strArr(result.nextSteps, 5);
    if (!channels.length || !cadence || !nextSteps.length) {
      throw new AiError(502, 'AI returned an incomplete strategy');
    }

    return json(200, {
      summary: clean(result.summary, 600),
      channels,
      cadence,
      messagingAngles: strArr(result.messagingAngles, 5),
      nextSteps,
      risks: strArr(result.risks, 5),
    });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
