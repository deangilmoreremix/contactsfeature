import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createStructured } from "../_shared/responses.ts";
import { HttpError, capArray, capString, consumeQuota, consumeQuotaUnlessDemo, handleError, jsonError, newRequestId, readJsonLimited, requireUser, withCors } from '../_shared/auth.ts'

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface SummarizationRequest {
  fileName: string;
  /** Extracted text. Optional when a native file/image is supplied. */
  text?: string;
  /** Native document: base64 (or a full data: URL). PDFs go to input_file, images to input_image. */
  fileData?: string;
  /** MIME type of fileData, e.g. application/pdf, image/png. Inferred from a data: URL or fileName when omitted. */
  mimeType?: string;
  context?: {
    contactName?: string;
    companyName?: string;
  };
  /** Ignored: the model is chosen by server-side tier config. */
  model?: string;
  /** When true, returns a heuristic summary without calling the API. */
  demo?: boolean;
}

interface SummarizationResponse {
  summary: string;
  keyPoints: string[];
  sentiment: 'positive' | 'neutral' | 'negative';
  confidence: number;
  model: string;
}

const MAX_TEXT_CHARS = 60000;
const MAX_FILE_BASE64_CHARS = 8_000_000; // ~6 MB decoded
const MAX_BODY_BYTES = 8_600_000; // base64 file + text + JSON overhead

function inferMime(fileName: string | undefined, mimeType: string | undefined, dataUrl: string): string | null {
  if (mimeType) return mimeType;
  const m = dataUrl.match(/^data:([^;,]+)[;,]/);
  if (m) return m[1];
  const ext = (fileName || '').toLowerCase().split('.').pop();
  const map: Record<string, string> = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif',
  };
  return ext && map[ext] ? map[ext] : null;
}

function errorBody(error: string) {
  return { error, summary: "Unable to summarize document", keyPoints: [], sentiment: "neutral", confidence: 0, model: "error" };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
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
    const __body = await readJsonLimited(req, MAX_BODY_BYTES);
    await consumeQuotaUnlessDemo(auth, __body)
    const { fileName, text, fileData, mimeType, context, demo }: SummarizationRequest = __body

    const hasText = typeof text === "string" && text.trim().length > 0;
    const hasFile = typeof fileData === "string" && fileData.length > 0;

    if (!hasText && !hasFile) {
      return json({ ...errorBody("No text or file provided for summarization"), summary: "No content to summarize", model: "none" }, 400);
    }

    // DEMO path: heuristic extract, no API call.
    if (demo === true) {
      const source = hasText ? text!.trim() : "";
      const sentences = source.split(/(?<=[.!?])\s+/).filter(Boolean);
      return json({
        summary: sentences.slice(0, 2).join(" ") || "[demo] Native file summarization requires the live path.",
        keyPoints: sentences.slice(2, 5),
        sentiment: "neutral",
        confidence: 30,
        model: "demo",
      } satisfies SummarizationResponse, 200);
    }

    const contextInfo = context && typeof context === 'object'
      ? `This document is related to ${capString(context.contactName, 200) || 'a contact'}${context.companyName ? ` from ${capString(context.companyName, 200)}` : ''}.`
      : '';

    const instructions = `You are a professional document analyst. Analyze the provided document and return a structured summary. ${contextInfo}

Guidelines:
- summary: a concise 2-3 sentence summary of the document's main content and purpose.
- keyPoints: 3-5 specific, actionable key points taken from the document. Never add facts that are not in the document.
- sentiment: the overall tone: positive, neutral, or negative.
- confidence: integer 0-100 for how well you could read and understand the document. Use a low value when the content is unreadable, truncated, scanned poorly, or too short to judge.`;

    const content: Array<Record<string, unknown>> = [
      { type: "input_text", text: `Analyze this document titled "${capString(fileName, 200).replace(/["\r\n]/g, ' ') || 'Untitled'}".` },
    ];
    if (hasText) {
      content.push({ type: "input_text", text: text!.substring(0, MAX_TEXT_CHARS) });
    }
    if (hasFile) {
      if (fileData!.length > MAX_FILE_BASE64_CHARS) {
        return json({ ...errorBody("File too large (max ~6 MB)"), model: "none" }, 413);
      }
      const dataUrlGuess = fileData!.startsWith("data:") ? fileData! : "";
      const mime = inferMime(fileName, mimeType, dataUrlGuess);
      if (!mime || !(mime === "application/pdf" || mime.startsWith("image/"))) {
        return json({ ...errorBody("Unsupported file type; send a PDF or image, or pass extracted text"), model: "none" }, 400);
      }
      const dataUrl = fileData!.startsWith("data:") ? fileData! : `data:${mime};base64,${fileData}`;
      if (mime === "application/pdf") {
        content.push({ type: "input_file", filename: capString(fileName, 200).replace(/[^\w. -]/g, "_") || "document.pdf", file_data: dataUrl });
      } else {
        content.push({ type: "input_image", image_url: dataUrl });
      }
    }

    const { data: parsed, model: modelUsed } = await createStructured<{
      summary: string;
      keyPoints: string[];
      sentiment: string;
      confidence: number;
    }>({
      tier: "fast",
      instructions,
      input: [{ role: "user", content }],
      schemaName: "document_summary",
      maxOutputTokens: 1000,
      schema: {
        type: "object",
        properties: {
          summary: { type: "string" },
          keyPoints: { type: "array", items: { type: "string" } },
          sentiment: { type: "string", enum: ["positive", "neutral", "negative"] },
          confidence: { type: "integer" },
        },
        required: ["summary", "keyPoints", "sentiment", "confidence"],
      },
    });

    const result: SummarizationResponse = {
      summary: parsed.summary,
      keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
      sentiment: (['positive', 'neutral', 'negative'] as const).includes(parsed.sentiment as any)
        ? parsed.sentiment as SummarizationResponse['sentiment']
        : 'neutral',
      confidence: Math.min(100, Math.max(0, Math.round(Number(parsed.confidence) || 0))),
      model: modelUsed,
    };

    return json(result, 200);

  } catch (error) {
    return handleError(error, requestId, 'document-summarizer', req)
  }
}));
