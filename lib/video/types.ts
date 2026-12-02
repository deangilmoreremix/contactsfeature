export interface StoryboardScene {
  scene: number;
  durationSeconds: number;
  visual: string;
  narration: string;
  onScreenText: string;
}

export interface VideoPlan {
  script: string;
  storyboard: StoryboardScene[];
}

export interface VideoJobPayload {
  contact_id: string;
  template?: string;
  script: string;
  props?: any;
  mood?: string | null;
  /** Defaults to 'pending'. */
  status?: VideoJobStatus;
  error?: string | null;
}

/**
 * pending         plan saved and queued for a render worker (processPendingVideoJobs)
 * processing      a worker is rendering
 * needs_provider  plan saved but no render provider is configured (VIDEO_RENDER_URL)
 * ready           rendered; `video_url` holds the result. NOT delivered to the contact.
 * failed          see `error`
 */
export type VideoJobStatus = "pending" | "processing" | "needs_provider" | "ready" | "failed";

export interface VideoJobRecord {
  id: string;
  contact_id: string;
  template: string | null;
  props: any;
  video_base64: string | null;
  video_url?: string | null;
  mood?: string | null;
  error?: string | null;
  status: VideoJobStatus;
  created_at: string;
  updated_at: string;
}
