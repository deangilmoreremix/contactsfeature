/**
 * Image generation is implemented by the Netlify function `gemini-image-generator` (the former
 * placeholder edge function of the same name was removed). Set NETLIFY_FUNCTIONS_BASE_URL
 * (e.g. https://app.example.com/.netlify/functions) to enable it; when unset, image generation is
 * silently skipped. Failures never fail the calling request.
 */
export async function generateImages(
  authHeader: string,
  payload: Record<string, unknown>,
): Promise<Array<Record<string, unknown>>> {
  const base = (Deno.env.get("NETLIFY_FUNCTIONS_BASE_URL") ?? "").trim().replace(/\/+$/, "");
  if (!base || !/^https:\/\//i.test(base)) return [];
  try {
    const res = await fetch(`${base}/gemini-image-generator`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: authHeader },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.warn("image generation returned", res.status);
      return [];
    }
    const out = await res.json();
    return out?.success && Array.isArray(out.images) ? out.images.slice(0, 4) : [];
  } catch (e) {
    console.warn("image generation failed:", e instanceof Error ? e.name : "error");
    return [];
  }
}
