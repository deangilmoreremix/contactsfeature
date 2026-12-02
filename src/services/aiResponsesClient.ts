/**
 * Browser client for the server-side OpenAI Responses API proxy (netlify/functions/ai-respond.js).
 * No OpenAI key ever exists in the browser. Throws on failure: callers must show the error,
 * never substitute fake data.
 */

import { supabase } from '../lib/supabase';
import { apiKeyErrorFields } from '../utils/authedFetch';
import type { ModelTier, SmartCRMTask } from '../config/ai';

export interface AIFunctionTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict?: boolean;
}

export interface AIResponseOptions {
  task?: SmartCRMTask | 'analytics';
  tier?: ModelTier;
  instructions?: string;
  input: string | Array<Record<string, unknown>>;
  webSearch?: boolean | {
    searchContextSize?: 'low' | 'medium' | 'high';
    allowedDomains?: string[];
    userLocation?: { country?: string; city?: string; region?: string; timezone?: string };
  };
  functions?: AIFunctionTool[];
  jsonSchema?: { name: string; schema: Record<string, unknown>; strict?: boolean };
  maxOutputTokens?: number;
  previousResponseId?: string;
  signal?: AbortSignal;
}

export interface AICitation {
  url: string;
  title: string;
  startIndex?: number;
  endIndex?: number;
}

export interface AIResponseResult<T = unknown> {
  text: string;
  json?: T;
  citations: AICitation[];
  functionCalls: Array<{ callId: string; name: string; arguments: Record<string, unknown> }>;
  responseId: string;
  model: string;
  status: string;
}

export class AIRequestError extends Error {
  constructor(message: string, public status: number, public code?: string, public provider?: string) {
    super(message);
    this.name = 'AIRequestError';
  }
}

const ENDPOINT = '/.netlify/functions/ai-respond';
const REQUEST_TIMEOUT_MS = 180_000; // reasoning + web search can take a while

export async function aiRespond<T = unknown>(options: AIResponseOptions): Promise<AIResponseResult<T>> {
  const { signal, ...payload } = options;
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new AIRequestError('Please sign in to use AI features.', 401);
  }

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload),
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if ((err as Error).name === 'TimeoutError') {
      throw new AIRequestError('The AI request timed out. Please try again.', 504);
    }
    throw new AIRequestError('Could not reach the AI service. Check your connection and try again.', 0);
  }

  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;
  if (!data) {
    // e.g. the SPA fallback HTML when Netlify functions are not running (plain `vite` dev server).
    throw new AIRequestError(
      'The AI service is not available. Run the app with `netlify dev` so serverless functions are served.',
      res.status || 502
    );
  }
  if (!res.ok) {
    const f = apiKeyErrorFields(res.status, data);
    throw new AIRequestError(data.error || `AI request failed (${res.status})`, res.status, f.code, f.provider);
  }
  return data as AIResponseResult<T>;
}

/** Convenience: structured JSON output validated by the model against `schema`. */
export async function aiJson<T>(
  options: Omit<AIResponseOptions, 'jsonSchema'> & { schemaName: string; schema: Record<string, unknown> }
): Promise<T> {
  const { schemaName, schema, ...rest } = options;
  const result = await aiRespond<T>({ ...rest, jsonSchema: { name: schemaName, schema, strict: true } });
  if (result.json === undefined) throw new AIRequestError('AI returned no structured result', 502);
  return result.json;
}
