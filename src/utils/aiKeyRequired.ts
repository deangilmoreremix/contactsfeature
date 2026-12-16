/**
 * BYOK: AI features run on the user's own OpenAI key. When a function replies 428
 * { code: 'ai_key_required' } (no key saved, or OpenAI rejected it) the fetch helpers throw this
 * error, so every existing error banner shows a clear instruction instead of a generic failure.
 */
export const AI_KEY_REQUIRED_EVENT = 'smartcrm:ai-key-required';
export const AI_KEY_CHANGED_EVENT = 'smartcrm:ai-key-changed';
export const AI_KEY_REQUIRED_MESSAGE = 'Add your OpenAI API key in Settings to use AI features.';

export class AiKeyRequiredError extends Error {
  readonly code = 'ai_key_required';

  constructor(message: string = AI_KEY_REQUIRED_MESSAGE) {
    super(message);
    this.name = 'AiKeyRequiredError';
  }
}

export const isAiKeyRequiredError = (err: unknown): err is AiKeyRequiredError =>
  err instanceof AiKeyRequiredError ||
  (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ai_key_required');

/** Tell the UI (banner, settings) that an AI call was blocked for lack of a usable key. */
export const notifyAiKeyRequired = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AI_KEY_REQUIRED_EVENT));
};

/** Tell the UI the saved key changed so it can refresh its status. */
export const notifyAiKeyChanged = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AI_KEY_CHANGED_EVENT));
};
