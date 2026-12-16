// OpenAI image generation for edge functions, using the caller's own (BYOK) key.
// Returns data URLs so nothing is stored or proxied by a third party.

export type GeneratedImage = { url: string; model: string };

const IMAGE_SIZES = new Set(["1024x1024", "1536x1024", "1024x1536"]);

export async function generateImages(
  apiKey: string,
  prompt: string,
  size = "1024x1024",
  count = 1,
): Promise<GeneratedImage[]> {
  const body = {
    model: "gpt-image-1",
    prompt: prompt.slice(0, 4000),
    size: IMAGE_SIZES.has(size) ? size : "1024x1024",
    n: Math.max(1, Math.min(count, 4)),
  };
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Image generation failed (${res.status})`);
  const data = await res.json() as { data?: Array<{ b64_json?: string }> };
  return (data.data ?? [])
    .filter((d) => d.b64_json)
    .map((d) => ({ url: `data:image/png;base64,${d.b64_json}`, model: body.model }));
}
