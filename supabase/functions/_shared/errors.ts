// Error helpers so edge functions never echo internal error details to clients.

/** Throw this for messages that are safe and useful to show the caller (validation etc.). */
export class PublicError extends Error {}

/** Log the real error server-side; return only a generic message unless it is a PublicError. */
export function safeError(error: unknown): string {
  console.error("edge function error:", error);
  return error instanceof PublicError ? error.message : "Internal server error";
}
