const { withAuthQuota } = require('./_quota');
const { reportError, badRequest } = require('./_errors');
const { isDemoRequest, parseEventBody, demoResponse } = require('./_demo');
const { supabase } = require('./_supabaseClient');
const { requireOwned } = require('./_ownership');
const { createResponse } = require('./_responses');


exports.handler = withAuthQuota(async (event, user) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      body: JSON.stringify({ error: 'Method not allowed' })
    };
  }

  // Demo requests: flagged demo output, no OpenAI call, no database writes.
  const demoBody = parseEventBody(event);
  if (isDemoRequest(demoBody)) return demoResponse('discovery-questions', demoBody);

  try {
    const {
      contact,
      meetingContext,
      questionType = 'comprehensive',
      aiProvider = 'openai'
    } = JSON.parse(event.body);

    // The service client bypasses RLS: the entity must belong to the caller.
    await requireOwned('contacts', contact, user.id, 'contact');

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
    if (error && (error.statusCode === 400 || error.statusCode === 404) && error.detail === undefined) {
      return { statusCode: error.statusCode, body: JSON.stringify({ success: false, error: error.message }) };
    }
    console.error('Discovery questions generation failed:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({
        success: false,
        error: 'Discovery questions generation failed',
        correlationId: reportError('discovery-questions', error)
      })
    };
  }
});

async function generateWithOpenAI(contact, meetingContext, questionType) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OpenAI API key not configured');
    }

    const systemPrompt = `You are an expert sales discovery specialist. Generate strategic discovery questions that uncover pain points, requirements, decision criteria, and success factors.`;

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

    const { json: content } = await createResponse({
      task: 'communication',
      instructions: systemPrompt,
      input: userPrompt,
      jsonSchema: { name: 'discovery_questions', schema: {
              type: "object",
              properties: {
                questions: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      category: { type: "string" },
                      question: { type: "string" },
                      rationale: { type: "string" },
                      priority: { type: "string", enum: ["high", "medium", "low"] }
                    },
                    required: ["category", "question", "rationale", "priority"]
                  }
                }
              },
              required: ["questions"]
            } },
      maxOutputTokens: 8000,
    });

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
