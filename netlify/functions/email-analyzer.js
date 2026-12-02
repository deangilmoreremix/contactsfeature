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
  if (isDemoRequest(demoBody)) return demoResponse('email-analyzer', demoBody);

  try {
    const {
      content,
      recipient,
      analysisType = 'comprehensive',
      aiProvider = 'openai'
    } = JSON.parse(event.body);

    // The service client bypasses RLS: the entity must belong to the caller.
    await requireOwned('contacts', recipient, user.id, 'recipient');

    console.log('Email analysis request:', {
      recipientId: recipient?.id,
      analysisType,
      aiProvider
    });

    let result;

    // Route to appropriate AI provider
    switch (aiProvider) {
      case 'openai':
        result = await analyzeWithOpenAI(content, recipient, analysisType);
        break;
      case 'gemini':
        result = await analyzeWithGemini(content, recipient, analysisType);
        break;
      default:
        result = await analyzeWithOpenAI(content, recipient, analysisType);
    }

    // Store analysis results
    if (recipient) {
      await supabase
        .from('email_analyses')
        .insert({
          contact_id: recipient.id,
          email_subject: content.subject,
          analysis_type: analysisType,
          sentiment_score: result.sentiment?.score,
          engagement_score: result.engagement?.score,
          recommendations: result.recommendations,
          ai_provider: aiProvider,
          created_at: new Date().toISOString()
        });
    }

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
        provider: aiProvider,
        timestamp: new Date().toISOString()
      })
    };
  } catch (error) {
    if (error && (error.statusCode === 400 || error.statusCode === 404) && error.detail === undefined) {
      return { statusCode: error.statusCode, body: JSON.stringify({ success: false, error: error.message }) };
    }
    console.error('Email analysis failed:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({
        success: false,
        error: 'Email analysis failed',
        correlationId: reportError('email-analyzer', error)
      })
    };
  }
});

async function analyzeWithOpenAI(content, recipient, analysisType) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OpenAI API key not configured');
    }

    const systemPrompt = `You are an expert email analyst specializing in B2B sales communication. Analyze emails for sentiment, engagement potential, improvement opportunities, and response strategies.`;

    const userPrompt = `Analyze this email for ${analysisType} insights:

Email Content:
Subject: ${content.subject}
Body: ${content.body}

${recipient ? `Recipient: ${recipient.name} (${recipient.title} at ${recipient.company})` : ''}

Provide analysis in JSON format with:
{
  "sentiment": {"score": number, "label": "positive|neutral|negative", "confidence": number},
  "engagement": {"score": number, "potential": "high|medium|low", "factors": []},
  "improvements": ["suggestion1", "suggestion2"],
  "recommendations": ["action1", "action2"],
  "response_strategy": {"approach": "string", "timing": "string", "tone": "string"}
}`;

    const { text } = await createResponse({
      task: 'analysis',
      instructions: systemPrompt,
      input: userPrompt,
      maxOutputTokens: 8000,
    });
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('The model did not return JSON');
    const analysis = JSON.parse(jsonMatch[0]);

    return {
      sentiment: analysis.sentiment || { score: 0, label: 'neutral', confidence: 50 },
      engagement: analysis.engagement || { score: 50, potential: 'medium', factors: [] },
      improvements: analysis.improvements || [],
      recommendations: analysis.recommendations || [],
      response_strategy: analysis.response_strategy || { approach: 'professional', timing: '24h', tone: 'friendly' },
      analysisType,
      analyzed: new Date().toISOString()
    };
  } catch (error) {
    console.error('OpenAI email analysis failed:', error);
    throw error;
  }
}

async function analyzeWithGemini(content, recipient, analysisType) {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('Gemini API key not configured');
    }

    const prompt = `Analyze this email for ${analysisType} insights:

Subject: ${content.subject}
Body: ${content.body}
Recipient: ${recipient ? `${recipient.name} at ${recipient.company}` : 'Unknown'}

Return JSON with sentiment, engagement, improvements, recommendations, and response_strategy.`;

    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{
          parts: [{
            text: prompt
          }]
        }],
        generationConfig: {
          temperature: 0.2,
          topK: 32,
          topP: 0.8,
          maxOutputTokens: 800
        }
      })
    });

    if (!response.ok) {
      throw new Error(`Gemini API error: ${response.statusText}`);
    }

    const data = await response.json();
    const responseContent = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!responseContent) {
      throw new Error('Invalid response from Gemini');
    }

    // Extract JSON from the response text
    const jsonMatch = responseContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('No JSON found in response');
    }

    const analysis = JSON.parse(jsonMatch[0]);

    return {
      sentiment: analysis.sentiment || { score: 0, label: 'neutral', confidence: 50 },
      engagement: analysis.engagement || { score: 50, potential: 'medium', factors: [] },
      improvements: analysis.improvements || [],
      recommendations: analysis.recommendations || [],
      response_strategy: analysis.response_strategy || { approach: 'professional', timing: '24h', tone: 'friendly' },
      analysisType,
      analyzed: new Date().toISOString()
    };
  } catch (error) {
    console.error('Gemini email analysis failed:', error);
    throw error;
  }
}