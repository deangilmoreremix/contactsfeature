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
      contact,
      interactionHistory = [],
      timeframe = '30d',
      optimizationType = 'comprehensive',
      aiProvider = 'openai'
    } = JSON.parse(event.body);

    console.log('Communication optimization request:', {
      contactId: contact.id,
      timeframe,
      optimizationType,
      aiProvider
    });

    let result;

    // Route to appropriate AI provider
    switch (aiProvider) {
      case 'openai':
        result = await optimizeWithOpenAI(contact, interactionHistory, timeframe, optimizationType);
        break;
      default:
        result = await optimizeWithOpenAI(contact, interactionHistory, timeframe, optimizationType);
    }

    // Store optimization results
    await supabase
      .from('communication_optimizations')
      .insert({
        contact_id: contact.id,
        optimization_type: optimizationType,
        optimal_timing: result.optimalTiming,
        communication_style: result.communicationStyle,
        channel_preferences: result.channelPreferences,
        recommendations: result.recommendations,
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
    console.error('Communication optimization failed:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({
        success: false,
        error: 'Communication optimization failed',
        details: error.message
      })
    };
  }
};

async function optimizeWithOpenAI(contact, interactionHistory, timeframe, optimizationType) {
  try {
    const apiKey = require('./_userKey').currentAi().apiKey;
    if (!apiKey) {
      throw new Error('OpenAI API key not configured');
    }

    const systemPrompt = `You are an expert communication strategist specializing in B2B sales optimization. Analyze interaction patterns and provide personalized communication strategies. Respond with valid JSON only.`;

    const userPrompt = `Analyze communication patterns and optimize strategy for this contact:

Contact: ${contact.name} (${contact.title} at ${contact.company})
Timeframe: ${timeframe}
Interaction History: ${JSON.stringify(interactionHistory)}

Provide optimization analysis with:
{
  "optimalTiming": {"bestDay": "string", "bestTime": "string", "timezone": "string"},
  "communicationStyle": {"tone": "string", "frequency": "string", "approach": "string"},
  "channelPreferences": {"primary": "string", "secondary": "string", "avoid": []},
  "engagementPatterns": {"peakHours": [], "responseTime": "string", "preferences": []},
  "recommendations": ["action1", "action2"],
  "nextSteps": ["immediate", "short_term", "long_term"]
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
      optimalTiming: content.optimalTiming || { bestDay: 'Tuesday', bestTime: '10:00', timezone: 'UTC' },
      communicationStyle: content.communicationStyle || { tone: 'professional', frequency: 'weekly', approach: 'consultative' },
      channelPreferences: content.channelPreferences || { primary: 'email', secondary: 'phone', avoid: [] },
      engagementPatterns: content.engagementPatterns || { peakHours: ['9-11', '14-16'], responseTime: '24h', preferences: [] },
      recommendations: content.recommendations || [],
      nextSteps: content.nextSteps || [],
      optimizationType,
      analyzed: new Date().toISOString()
    };
  } catch (error) {
    console.error('OpenAI communication optimization failed:', error);
    throw error;
  }
}

// Require a valid Supabase session; these functions previously accepted anonymous calls.
exports.handler = _withAiAuth((event) => _handler(event));
