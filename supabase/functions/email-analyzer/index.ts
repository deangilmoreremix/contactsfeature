import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createJson } from "../_shared/responses.ts";
import { keyForRequest } from "../_shared/userKeys.ts";
import { isDemoRequest } from "../_shared/demo.ts";
import { HttpError, capArray, capString, consumeQuota, consumeQuotaUnlessDemo, handleError, jsonError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface EmailAnalysisRequest {
  emailSubject: string;
  emailBody: string;
  context?: string;
  recipient?: {
    name: string;
    title: string;
    company: string;
    industry?: string;
  };
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  const requestId = newRequestId()
  try {
    const auth = await requireUser(req)
    const __body = await readJsonLimited(req, 1_000_000);
    await consumeQuotaUnlessDemo(auth, __body)
    const requestBody: EmailAnalysisRequest = __body

    // Demo requests: flagged heuristic analysis of the supplied text, no OpenAI call.
    if (isDemoRequest(requestBody) && requestBody.emailSubject && requestBody.emailBody) {
      const text = String(requestBody.emailBody);
      const sentences = text.split(/[.!?]+/).map((x) => x.trim()).filter(Boolean);
      const words = text.split(/\s+/).filter(Boolean);
      const hasQuestion = text.includes("?");
      return new Response(
        JSON.stringify({
          metrics: {
            wordCount: words.length,
            sentenceCount: sentences.length,
            avgSentenceLength: sentences.length ? Math.round(words.length / sentences.length) : 0,
            paragraphCount: text.split(/\n\s*\n/).filter((x) => x.trim()).length,
            subjectLength: String(requestBody.emailSubject).length,
          },
          toneAnalysis: { formal: 25, friendly: 30, persuasive: 20, urgent: 5, informative: 20 },
          dominantTone: "friendly",
          qualityScore: 70,
          responseLikelihood: hasQuestion ? 55 : 40,
          improvements: [
            { type: "suggestion", description: "Demo data: end with one specific, low-friction question." },
            { type: "subject", description: "Demo data: keep the subject under 60 characters." },
          ],
          assessment: "Demo data: a heuristic assessment, not a live model analysis.",
          confidence: 0,
          model: "demo",
          demo: true,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // BYOK: use the caller's own OpenAI key; no key -> HTTP 402 NO_API_KEY (via handleError).
    const openaiApiKey = await keyForRequest(auth.user.id);

    const {
      emailSubject,
      emailBody,
      context,
      recipient,
    } = requestBody;

    if (!emailSubject || !emailBody) {
      return new Response(
        JSON.stringify({ error: "Email subject and body are required" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const recipientContext = recipient && typeof recipient === "object"
      ? `\n\nRecipient Context:\n- Name: ${capString(recipient.name, 200)}\n- Title: ${capString(recipient.title, 200)}\n- Company: ${capString(recipient.company, 200)}\n- Industry: ${capString(recipient.industry, 200) || "Not specified"}`
      : "";

    const additionalContext = context
      ? `\n\nAdditional Context:\n${capString(context, 4000)}`
      : "";

    const systemPrompt = `You are an expert email analyst specializing in B2B sales communication. You analyze emails for:
- Effectiveness and engagement potential
- Tone and sentiment appropriateness
- Structure and clarity
- Call-to-action strength
- Response likelihood
- Areas for improvement

Provide detailed, actionable analysis that helps improve email performance.

Return ONLY valid JSON with this exact structure:
{
  "metrics": {
    "wordCount": number,
    "sentenceCount": number,
    "avgSentenceLength": number,
    "paragraphCount": number,
    "subjectLength": number
  },
  "toneAnalysis": {
    "formal": number (0-100),
    "friendly": number (0-100),
    "persuasive": number (0-100),
    "urgent": number (0-100),
    "informative": number (0-100)
  },
  "dominantTone": "string (one of: formal, friendly, persuasive, urgent, informative)",
  "qualityScore": number (0-100),
  "responseLikelihood": number (0-100),
  "improvements": [
    {
      "type": "string (issue, suggestion, structural, subject)",
      "description": "specific actionable improvement"
    }
  ],
  "assessment": "overall email assessment in 2-3 sentences",
  "confidence": number (0-100)
}`;

    const userPrompt = `Analyze this email comprehensively:

Subject: ${capString(emailSubject, 500)}

Body:
${capString(emailBody, 30000)}
${recipientContext}
${additionalContext}

Provide detailed analysis covering:
1. **Metrics**: Calculate word count, sentence count, average sentence length, paragraph count, subject length
2. **Tone Analysis**: Score the email on formal, friendly, persuasive, urgent, and informative tones (0-100 each, total should be ~100)
3. **Dominant Tone**: Identify the primary tone
4. **Quality Score**: Overall email quality (0-100) based on clarity, structure, personalization, and effectiveness
5. **Response Likelihood**: Probability recipient will respond (0-100) based on engagement factors
6. **Improvements**: List 3-6 specific, actionable improvements with types (issue, suggestion, structural, subject)
7. **Assessment**: Provide 2-3 sentence overall assessment
8. **Confidence**: Your confidence in this analysis (0-100)

Consider:
- Subject line effectiveness (length, clarity, curiosity)
- Email structure (greeting, body, CTA, closing)
- Personalization level
- Call-to-action clarity and strength
- Length appropriateness
- Professionalism vs. approachability balance
- Grammar and clarity
- Likelihood to prompt response

Return ONLY valid JSON, no other text.`;

    const analysis = await createJson({
      apiKey: openaiApiKey,
      tier: "thinking",
      instructions: systemPrompt,
      input: userPrompt,
      maxOutputTokens: 1000,
    });

    const result = {
      metrics: analysis.metrics,
      toneAnalysis: analysis.toneAnalysis,
      dominantTone: analysis.dominantTone,
      qualityScore: analysis.qualityScore,
      responseLikelihood: analysis.responseLikelihood,
      improvements: analysis.improvements,
      assessment: analysis.assessment,
      confidence: analysis.confidence,
      model: "gpt-4o",
    };

    return new Response(JSON.stringify(result), {
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    return handleError(error, requestId, 'email-analyzer', req)
  }
}));
