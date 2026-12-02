import { logger } from "../core/logger";
import { getEnv } from "../core/env";

export class VideoProviderNotConfiguredError extends Error {
  constructor() {
    super("No video render provider is configured. Set VIDEO_RENDER_URL (and optionally VIDEO_RENDER_API_KEY) on the server.");
    this.name = "VideoProviderNotConfiguredError";
  }
}

export const isVideoProviderConfigured = () => !!getEnv("VIDEO_RENDER_URL");

export interface RenderResult {
  videoUrl: string;
}

/**
 * Renders a video through an external provider (e.g. a Remotion Lambda / Cloud Run wrapper).
 * Contract for VIDEO_RENDER_URL: POST JSON { template, script, storyboard, props } with an optional
 * `Authorization: Bearer VIDEO_RENDER_API_KEY`; it must answer 200 with JSON { video_url | videoUrl }.
 * Throws VideoProviderNotConfiguredError when no provider is set. Never fabricates a video.
 */
export async function renderVideo(
  template: string,
  script: string,
  props: any,
  fetchImpl: typeof fetch = fetch
): Promise<RenderResult> {
  const url = getEnv("VIDEO_RENDER_URL");
  if (!url) throw new VideoProviderNotConfiguredError();

  logger.info("Rendering video via provider", { template });
  const apiKey = getEnv("VIDEO_RENDER_API_KEY");
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({ template, script, storyboard: props?.storyboard ?? [], props })
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Video provider error (${res.status}): ${text.slice(0, 200)}`);
  }
  const json: any = await res.json().catch(() => null);
  const videoUrl = json?.video_url || json?.videoUrl;
  if (!videoUrl || typeof videoUrl !== "string") {
    throw new Error("Video provider did not return a video_url");
  }
  return { videoUrl };
}
