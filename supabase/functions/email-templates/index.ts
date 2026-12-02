import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createJson } from "../_shared/responses.ts";
import { keyForRequest } from "../_shared/userKeys.ts";
import { isDemoRequest } from "../_shared/demo.ts";
import { HttpError, UUID_RE, capArray, capString, consumeQuota, handleError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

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
    const supabaseClient = auth.userClient;

    if (req.method === "GET") {
      const url = new URL(req.url);
      const category = url.searchParams.get("category");

      let query = supabaseClient
        .from("email_templates")
        .select("*")
        .order("created_at", { ascending: false });

      if (category && category !== "all") {
        query = query.eq("category", category);
      }

      const { data: templates, error } = await query;

      if (error) {
        throw error;
      }

      return new Response(
        JSON.stringify({
          templates: templates || [],
          count: templates?.length || 0,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    if (req.method === "POST") {
      const __body = await readJsonLimited(req, 1_000_000);
      const requestBody = __body
      const {
        action,
        templateData,
        aiGenerate,
        category,
        purpose,
      } = requestBody;

      // Demo requests: flagged canned template, no OpenAI call, nothing saved to the database.
      if (isDemoRequest(requestBody) && (action === "generate" || action === "create")) {
        const demoTemplate =
          action === "create" && templateData
            ? { ...templateData, id: "demo-template", is_default: false, is_ai_generated: false }
            : {
                id: "demo-template",
                name: "Demo intro template",
                description: "Demo data: a sample introduction template.",
                category: category || "general",
                subject: "Quick idea for {{company_name}}",
                body: "Hi {{first_name}},\n\n[Demo content] I thought {{company_name}} might benefit from a faster follow-up process. Open to a short chat?\n\nBest,\n{{sender_name}}",
                variables: ["first_name", "company_name", "sender_name"],
                is_default: false,
                is_ai_generated: true,
                model: "demo",
              };
        return new Response(
          JSON.stringify({ success: true, template: demoTemplate, aiGenerated: action === "generate", demo: true }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      if (action === "generate" && aiGenerate) {
        // Optional quota (AI_QUOTA_ENABLED) then BYOK: the caller's own OpenAI key (no key -> HTTP 402).
        await consumeQuota(auth);
        const openaiApiKey = await keyForRequest(auth.user.id);
        const systemPrompt = `You are an expert email template designer for B2B sales. Create professional, reusable email templates with:
- Clear, engaging subject lines
- Proper variable placeholders (use {{variable_name}} format)
- Professional structure (greeting, body, CTA, closing)
- Flexibility for personalization
- Industry best practices

Return ONLY valid JSON with this exact structure:
{
  "name": "template name",
  "description": "brief template description",
  "category": "${capString(category, 60).replace(/[^\w -]/g, "") || "general"}",
  "subject": "subject with {{variables}}",
  "body": "body content with {{variables}} and proper formatting",
  "variables": ["array", "of", "variable", "names"]
}`;

        const userPrompt = `Create a professional email template for: ${capString(purpose, 300) || capString(category, 60) || "general business communication"}

Template should:
1. Include appropriate variable placeholders for personalization
2. Have a compelling subject line
3. Be structured for ${capString(category, 60) || "general"} emails
4. Include common variables like {{first_name}}, {{company_name}}, {{sender_name}}
5. Be professional yet approachable
6. Include a clear call-to-action
7. List all variables used in the "variables" array

Return ONLY valid JSON, no other text.`;

        const generatedTemplate = await createJson({
          apiKey: openaiApiKey,
          tier: "fast",
          instructions: systemPrompt,
          input: userPrompt,
          maxOutputTokens: 800,
        });

                const { data: newTemplate, error: insertError } = await supabaseClient
          .from("email_templates")
          .insert({
            user_id: auth.user.id,
            name: capString(generatedTemplate.name, 200),
            description: capString(generatedTemplate.description, 1000),
            category: capString(generatedTemplate.category, 60) || "general",
            subject: capString(generatedTemplate.subject, 300),
            body: capString(generatedTemplate.body, 50000),
            variables: capArray<string>(generatedTemplate.variables, 50).map((v) => capString(v, 60)),
            is_default: false,
            is_ai_generated: true,
            model: "gpt-4o-mini",
          })
          .select()
          .single();

        if (insertError) {
          throw insertError;
        }

        return new Response(
          JSON.stringify({
            success: true,
            template: newTemplate,
            aiGenerated: true,
          }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      if (action === "create" && templateData) {
                const { data: newTemplate, error: insertError } = await supabaseClient
          .from("email_templates")
          .insert({
            user_id: auth.user.id,
            name: capString(templateData.name, 200),
            description: capString(templateData.description, 1000),
            category: capString(templateData.category, 60) || "general",
            subject: capString(templateData.subject, 300),
            body: capString(templateData.body, 50000),
            variables: capArray<string>(templateData.variables, 50).map((v) => capString(v, 60)),
            is_default: false,
            is_ai_generated: false,
          })
          .select()
          .single();

        if (insertError) {
          throw insertError;
        }

        return new Response(
          JSON.stringify({
            success: true,
            template: newTemplate,
          }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      throw new HttpError(400, "Invalid action or missing required data");
    }

    if (req.method === "PUT") {
      const { templateId, templateData } = await readJsonLimited(req, 200_000);

      if (typeof templateId !== "string" || !UUID_RE.test(templateId) || !templateData || typeof templateData !== "object") {
        throw new HttpError(400, "Template ID and data are required");
      }

      const { data: updatedTemplate, error: updateError } =
        await supabaseClient
          .from("email_templates")
          .update({
            name: capString(templateData.name, 200),
            description: capString(templateData.description, 1000),
            category: capString(templateData.category, 60) || "general",
            subject: capString(templateData.subject, 300),
            body: capString(templateData.body, 50000),
            variables: capArray<string>(templateData.variables, 50).map((v) => capString(v, 60)),
            updated_at: new Date().toISOString(),
          })
          .eq("id", templateId)
          .select()
          .single();

      if (updateError) {
        throw updateError;
      }

      return new Response(
        JSON.stringify({
          success: true,
          template: updatedTemplate,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    if (req.method === "DELETE") {
      const { templateId } = await readJsonLimited(req, 10_000);

      if (typeof templateId !== "string" || !UUID_RE.test(templateId)) {
        throw new HttpError(400, "Template ID is required");
      }

      const { error: deleteError } = await supabaseClient
        .from("email_templates")
        .delete()
        .eq("id", templateId);

      if (deleteError) {
        throw deleteError;
      }

      return new Response(
        JSON.stringify({
          success: true,
          deletedId: templateId,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    throw new HttpError(405, "Unsupported method");
  } catch (error) {
    return handleError(error, requestId, 'email-templates', req)
  }
}, "GET, POST, PUT, DELETE, OPTIONS"));
