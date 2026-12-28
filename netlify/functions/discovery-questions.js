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
      meetingContext,
      questionType = 'comprehensive',
      aiProvider = 'openai'
    } = JSON.parse(event.body);

    console.log('Discovery questions request:', {
      contactId: contact.id,
      questionType,
      aiProvider
    });

    let result;

    // Route to appropriate AI provider
    switch (aiProvider) {
      case 'openai':
        result = await generateWithOpenAI(contact, meetingContext, questionType);
        break;
      default:
        result = await generateWithOpenAI(contact, meetingContext, questionType);
    }

    // Store questions in database
    await supabase
      .from('discovery_questions')
      .insert({
        contact_id: contact.id,
        question_type: questionType,
        questions: result.questions,
        meeting_context: meetingContext,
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
    console.error('Discovery questions generation failed:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({
        success: false,
        error: 'Discovery questions generation failed',
        details: error.message
      })
    };
  }
};

async function generateWithOpenAI(contact, meetingContext, questionType) {
  try {
    const apiKey = require('./_userKey').currentAi().apiKey;
    if (!apiKey) {
      throw new Error('OpenAI API key not configured');
    }

    const systemPrompt = `You are an expert sales discovery specialist. Generate strategic discovery questions that uncover pain points, requirements, decision criteria, and success factors. Respond with valid JSON only.`;

    const userPrompt = `Generate ${questionType} discovery questions for this contact:

Contact: ${contact.name} (${contact.title} at ${contact.company})
Industry: ${contact.industry || 'Not specified'}
Meeting Type: ${meetingContext?.type || 'discovery'}
Duration: ${meetingContext?.duration || 30} minutes
Objective: ${meetingContext?.objective || 'Understand needs and qualify opportunity'}

Generate questions organized by category:
1. Current Situation & Pain Points
2. Desired Outcomes & Success Criteria
3. Decision Process & Timeline
4. Budget & Resources
5. Competition & Alternatives

Return as JSON with "questions" array containing objects with category, question, rationale, and priority.`;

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
      questions: content.questions || [],
      questionType,
      meetingContext,
      generated: new Date().toISOString()
    };
  } catch (error) {
    console.error('OpenAI discovery questions generation failed:', error);
    throw error;
  }
}

// Require a valid Supabase session; these functions previously accepted anonymous calls.
exports.handler = _withAiAuth((event) => _handler(event));
