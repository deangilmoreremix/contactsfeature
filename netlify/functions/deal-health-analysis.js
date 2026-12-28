const { DEFAULT_MODEL, getResponsesJson } = require('./_responsesText');
const { getUserClient } = require('./_supabaseClient');

const { withAiAuth: _withAiAuth } = require('./_auth');

const _handler = async (event) => {
  // Per-request client carrying the caller's JWT so RLS applies to every query
  const supabase = getUserClient(event.headers?.authorization || event.headers?.Authorization);
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      body: JSON.stringify({ error: 'Method not allowed' })
    };
  }

  try {
    const {
      deal,
      healthMetrics = [],
      analysisDepth = 'comprehensive',
      riskFactors = [],
      aiProvider = 'openai'
    } = JSON.parse(event.body);

    console.log('Deal health analysis request:', {
      dealId: deal.id,
      analysisDepth,
      aiProvider
    });

    let result;

    // Route to appropriate AI provider
    switch (aiProvider) {
      case 'openai':
        result = await analyzeWithOpenAI(deal, healthMetrics, analysisDepth, riskFactors);
        break;
      default:
        result = await analyzeWithOpenAI(deal, healthMetrics, analysisDepth, riskFactors);
    }

    // Store health analysis
    await supabase
      .from('deal_health_analyses')
      .insert({
        deal_id: deal.id,
        analysis_depth: analysisDepth,
        health_score: result.healthScore,
        risk_level: result.riskLevel,
        recommendations: result.recommendations,
        next_actions: result.nextActions,
        health_trends: result.healthTrends,
        ai_provider: 'openai',
        created_at: new Date().toISOString()
      });

    return {
      statusCode: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
      },
      body: JSON.stringify({
        success: true,
        data: result,
        provider: 'openai',
        timestamp: new Date().toISOString()
      })
    };
  } catch (error) {
    console.error('Deal health analysis failed:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({
        success: false,
        error: 'Deal health analysis failed',
        details: error.message
      })
    };
  }
};

async function analyzeWithOpenAI(deal, healthMetrics, analysisDepth, riskFactors) {
  try {
    const apiKey = require('./_userKey').currentAi().apiKey;
    if (!apiKey) {
      throw new Error('OpenAI API key not configured');
    }

    const systemPrompt = `You are an expert deal health analyst. Assess deal viability, identify risks, and provide actionable recommendations for deal progression and risk mitigation. Respond with valid JSON only.`;

    const userPrompt = `Analyze the health of this deal:

Deal: ${deal.name} (${deal.company})
Value: $${deal.value?.toLocaleString() || 'TBD'}
Stage: ${deal.stage}
Industry: ${deal.industry || 'Not specified'}

Current Metrics: ${JSON.stringify(healthMetrics)}
Risk Factors: ${JSON.stringify(riskFactors)}

Generate comprehensive health analysis with:
{
  "healthScore": "number 0-100",
  "riskLevel": "low|medium|high|critical",
  "healthIndicators": [
    {
      "metric": "string",
      "value": "number",
      "status": "good|warning|critical",
      "trend": "improving|stable|declining"
    }
  ],
  "riskFactors": [
    {
      "factor": "string",
      "severity": "low|medium|high",
      "probability": "number",
      "mitigation": "string"
    }
  ],
  "recommendations": ["action1", "action2"],
  "nextActions": [
    {
      "action": "string",
      "priority": "high|medium|low",
      "timeline": "string",
      "owner": "string"
    }
  ],
  "healthTrends": ["trend1", "trend2"]
}`;

    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        ...require('./_modelMap').responsesModelFields(require('./_userKey').currentAi().model),
        instructions: systemPrompt,
        input: require('./_responsesText').jsonInput(userPrompt),
        text: { format: { type: "json_object" } }
      })
    });

    if (!response.ok) {
      throw new Error(`OpenAI API error: ${response.statusText}`);
    }

    const data = await response.json();

    // Handle Responses API format
    const content = getResponsesJson(data);

    return {
      healthScore: content.healthScore || 75,
      riskLevel: content.riskLevel || 'medium',
      healthIndicators: content.healthIndicators || [],
      riskFactors: content.riskFactors || [],
      recommendations: content.recommendations || [],
      nextActions: content.nextActions || [],
      healthTrends: content.healthTrends || [],
      analysisDepth,
      analyzed: new Date().toISOString()
    };
  } catch (error) {
    console.error('OpenAI deal health analysis failed:', error);
    throw error;
  }
}

// Require a valid Supabase session; these functions previously accepted anonymous calls.
exports.handler = _withAiAuth((event) => _handler(event));
