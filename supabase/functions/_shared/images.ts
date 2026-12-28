// OpenAI image generation for edge functions, using the caller's own (BYOK) key.
// Returns data URLs so nothing is stored or proxied by a third party.

export type GeneratedImage = { url: string; model: string };

const IMAGE_SIZES = new Set(["1024x1024", "1536x1024", "1024x1536"]);

// Image models differ per OpenAI account; try them in order and move on only when the model is unavailable.
const IMAGE_MODELS = ["gpt-image-2", "gpt-image-1", "dall-e-3"];

export async function generateImages(
  apiKey: string,
  prompt: string,
  size = "1024x1024",
  count = 1,
): Promise<GeneratedImage[]> {
  const safeSize = IMAGE_SIZES.has(size) ? size : "1024x1024";
  const n = Math.max(1, Math.min(count, 4));
  let status = 0;
  for (const model of IMAGE_MODELS) {
    const body: Record<string, unknown> = model === "dall-e-3"
      ? { model, prompt: prompt.slice(0, 4000), size: safeSize === "1024x1024" ? safeSize : "1024x1024", n: 1, response_format: "b64_json" }
      : { model, prompt: prompt.slice(0, 4000), size: safeSize, n };
    const res = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    status = res.status;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const unavailable = status === 403 || status === 404 ||
        (status === 400 && /model/i.test(text) && /(does not exist|not found|invalid_value|not available|access)/i.test(text));
      if (unavailable) continue;
      throw new Error(`Image generation failed (${status})`);
    }
    const data = await res.json() as { data?: Array<{ b64_json?: string }> };
    return (data.data ?? [])
      .filter((d) => d.b64_json)
      .map((d) => ({ url: `data:image/png;base64,${d.b64_json}`, model }));
  }
  throw new Error(`Image generation failed (${status})`);
}
