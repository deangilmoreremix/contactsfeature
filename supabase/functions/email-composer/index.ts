import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createJson } from "../_shared/responses.ts";
import { keyForRequest } from "../_shared/userKeys.ts";
import { isDemoRequest } from "../_shared/demo.ts";
import { HttpError, UUID_RE, capArray, capJson, capString, consumeQuotaUnlessDemo, handleError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'
import { generateImages as generateBannerImages } from "../_shared/images.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface EmailCompositionRequest {
  contact: {
    id?: string;
    name: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    title: string;
    company: string;
    industry?: string;
  };
  purpose: string;
  tone?: string;
  length?: string;
  includeSignature?: boolean;
  webResearch?: string;
  companyContext?: any[];
  generateImages?: boolean;
  campaignId?: string;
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
    const requestBody: EmailCompositionRequest = __body

    // Demo requests: flagged canned output, no OpenAI call, nothing stored.
    if (isDemoRequest(requestBody)) {
      const demoContact = requestBody.contact || ({} as EmailCompositionRequest["contact"]);
      const demoName = demoContact.firstName || (demoContact.name || "there").split(" ")[0];
      const demoCompany = demoContact.company || "your company";
      return new Response(
        JSON.stringify({
          subject: `Quick idea for ${demoCompany}`,
          body: `Hi ${demoName},\n\n[Demo content] I noticed ${demoCompany} is growing. Teams like yours use SmartCRM to cut follow-up time in half. Worth a 15-minute chat this week?\n\nBest,\n[Your Name]`,
          purpose: requestBody.purpose || "introduction",
          tone: requestBody.tone || "professional",
          confidence: 0,
          model: "demo",
          demo: true,
          webResearchUsed: false,
          sources: [],
          images: [],
          bannerImageUrl: null,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // BYOK: use the caller's own OpenAI key; no key -> HTTP 402 NO_API_KEY (via handleError).
    const openaiApiKey = await keyForRequest(auth.user.id);

    const {
      contact: rawContact,
      purpose: rawPurpose,
      tone: rawTone = "professional",
      length: rawLength = "medium",
      includeSignature = true,
      webResearch: rawWebResearch,
      companyContext: rawCompanyContext,
      generateImages = false,
    } = requestBody;

    if (!rawContact || typeof rawContact !== "object" || !rawPurpose) {
      throw new HttpError(400, "Contact data and purpose are required");
    }

    // Input caps: everything below ends up in the prompt (and is untrusted).
    const purpose = capString(rawPurpose, 60);
    const tone = capString(rawTone, 30) || "professional";
    const length = capString(rawLength, 20) || "medium";
    const webResearch = capString(rawWebResearch, 4000);
    const companyContext = capArray<any>(rawCompanyContext, 10).map((c) => JSON.parse(capJson(c, 1000) || "null"));
    const contact = {
      id: typeof rawContact.id === "string" && UUID_RE.test(rawContact.id) ? rawContact.id : undefined,
      name: capString(rawContact.name, 200),
      firstName: capString(rawContact.firstName, 100),
      title: capString(rawContact.title, 200),
      company: capString(rawContact.company, 200),
      industry: capString(rawContact.industry, 200),
      email: capString(rawContact.email, 254),
    };
    if (!purpose) throw new HttpError(400, "Contact data and purpose are required");

    const firstName = contact.firstName || contact.name.split(" ")[0];
    const contextInfo = webResearch
      ? `\n\nRecent Research Context:\n${webResearch}`
      : "";

    const lengthGuidelines = {
      short: "Keep the email concise and to the point (50-100 words). Focus on one key message.",
      medium: "Write a balanced email with clear structure (100-200 words). Include introduction, main point, and call to action.",
      long: "Write a comprehensive email (200-350 words). Include detailed context, multiple points, and thorough explanation.",
    };

    const toneGuidelines = {
      professional:
        "Use formal business language, maintain respectful distance, focus on value and professionalism.",
      friendly:
        "Use warm, approachable language while maintaining professionalism. Be conversational and personable.",
      formal:
        "Use highly formal language, traditional business etiquette, and conservative phrasing.",
      casual:
        "Use relaxed, informal language as if speaking to a colleague. Be authentic and conversational.",
    };

    const purposeGuidelines = {
      introduction:
        "First outreach - establish credibility, show you've done research, provide clear value proposition, low-pressure ask.",
      "follow-up":
        "Reference previous interaction, provide update or additional value, gentle nudge towards next step.",
      proposal:
        "Present solution clearly, highlight benefits, address potential concerns, strong call to action.",
      "meeting-request":
        "Clear purpose for meeting, specific time suggestions, show respect for their time.",
      "thank-you":
        "Express genuine gratitude, reference specific points, suggest next steps if appropriate.",
      "check-in":
        "Maintain relationship, provide value, no heavy ask, keep door open.",
    };

    const systemPrompt = `You are an expert B2B sales email copywriter with deep expertise in personalized outreach. Your emails are known for:
- High response rates due to personalization and relevance
- Clear, compelling value propositions
- Natural, conversational tone that builds trust
- Strategic use of social proof and credibility markers
- Strong but not pushy calls to action

Guidelines:
- Tone: ${toneGuidelines[tone as keyof typeof toneGuidelines] || toneGuidelines.professional}
- Length: ${lengthGuidelines[length as keyof typeof lengthGuidelines] || lengthGuidelines.medium}
- Purpose: ${purposeGuidelines[purpose as keyof typeof purposeGuidelines] || "General business communication"}

Return ONLY valid JSON with this exact structure:
{
  "subject": "compelling subject line (40-60 characters)",
  "body": "email body with proper formatting and line breaks"
}`;

    const userPrompt = `Generate a ${tone} ${purpose} email for this contact:

Contact Information:
- Name: ${contact.name}
- Title: ${contact.title}
- Company: ${contact.company}
- Industry: ${contact.industry || "Not specified"}
- Email: ${contact.email || "Not provided"}
${contextInfo}

Requirements:
1. Use compelling, specific subject line that ${purpose === "introduction" ? "piques curiosity" : purpose === "follow-up" ? "references previous interaction" : "clearly states purpose"}
2. Personalized greeting using "${firstName}"
3. ${purpose === "introduction" ? "Show you've researched their company" : purpose === "follow-up" ? "Reference previous conversation naturally" : purpose === "proposal" ? "Lead with main benefit" : "State purpose clearly"}
4. Demonstrate understanding of their role/industry challenges
5. ${webResearch ? "Incorporate recent company news or developments" : "Include relevant context"}
6. Clear, specific call-to-action
7. ${includeSignature ? "Professional sign-off with placeholders: [Your Name], [Your Title], [Your Company], [Your Contact]" : "Simple closing"}

${length === "short" ? "Be extremely concise - every word must add value." : length === "long" ? "Provide thorough detail while maintaining engagement." : "Balance detail with brevity."}

Return ONLY valid JSON, no other text.`;

    const content = await createJson({
      apiKey: openaiApiKey,
      tier: "default",
      instructions: systemPrompt,
      input: userPrompt,
      maxOutputTokens: length === "long" ? 800 : length === "medium" ? 500 : 300,
    });

    let generatedImages: any[] = [];

    // Banner images come from the Netlify image function (skipped silently when NETLIFY_FUNCTIONS_BASE_URL is unset).
    if (generateImages === true) {
      generatedImages = await generateBannerImages(auth.authHeader, {
        prompt: `Create a professional email banner for ${contact.company} ${purpose} campaign. ${tone} style, suitable for email headers. Company: ${contact.company}, Industry: ${contact.industry || 'general'}. Make it visually appealing and brand-appropriate.`,
        variants: 2,
        aspect_ratio: '3:1',
        ...(contact.id ? { contact_id: contact.id } : {}),
      });
    }

    const result = {
      subject: content.subject,
      body: content.body,
      purpose,
      tone,
      confidence: 90,
      model: "gpt-4o",
      webResearchUsed: !!webResearch,
      sources: companyContext || [],
      images: generatedImages,
      bannerImageUrl: generatedImages.length > 0 ? generatedImages[0].url : null,
    };

    return new Response(JSON.stringify(result), {
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    return handleError(error, requestId, 'email-composer', req)
  }
}));
