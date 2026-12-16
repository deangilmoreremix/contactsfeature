/**
 * openai-contact-analysis: AI scoring and analysis of a single contact.
 * Body: { contact, analysisType?: 'full' }
 * Response: { score, insights, recommendations, riskFactors, opportunities, provider }
 */
const { withAiAuth } = require('./_auth');
const { parseBody, contactSummary, generateJson, json, errorResponse, AiError, num, strArr } = require('./_aiJson');

const handler = async (event) => {
  try {
    const body = parseBody(event);
    const contact = contactSummary(body.contact);
    if (!contact.name && !contact.email) throw new AiError(400, 'contact with a name or email is required');

    const result = await generateJson({
      instructions:
        'You are a B2B sales analyst. Assess how promising this contact is as a sales lead using ONLY the data given. ' +
        'If data is thin, say so in riskFactors and keep the score modest. Respond with JSON only.',
      input:
        `Contact:\n${JSON.stringify(contact)}\n\n` +
        'Return JSON: {"score": integer 0-100, "insights": string[], "recommendations": string[], ' +
        '"riskFactors": string[], "opportunities": string[]}. Each array has at most 6 short items.',
      maxOutputTokens: 1500,
    });

    return json(200, {
      score: num(result.score, 0, 100, 0),
      insights: strArr(result.insights, 6),
      recommendations: strArr(result.recommendations, 6),
      riskFactors: strArr(result.riskFactors, 6),
      opportunities: strArr(result.opportunities, 6),
      provider: 'openai',
    });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
