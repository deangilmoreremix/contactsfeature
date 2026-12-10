import { aiProxyFetch } from '../services/aiProxy';

interface ResponsesOutputPart { type?: string; text?: string }
interface ResponsesOutputItem { type?: string; content?: ResponsesOutputPart[] }

/**
 * Generate plain text with the real model through the authenticated ai-proxy.
 * Throws on any failure so callers can show an honest error instead of canned text.
 */
export async function aiGenerateText(
  system: string,
  user: string,
  options: { maxOutputTokens?: number; json?: boolean } = {}
): Promise<string> {
  const response = await aiProxyFetch('responses', {
    model: 'gpt-5.2',
    input: [
      { role: 'system', content: options.json ? `${system}\nRespond with valid JSON only.` : system },
      { role: 'user', content: user }
    ],
    ...(options.json ? { text: { format: { type: 'json_object' } } } : {}),
    max_output_tokens: options.maxOutputTokens ?? 800
  });

  if (!response.ok) {
    throw new Error(`AI generation failed (${response.status})`);
  }

  const data = await response.json();
  const text = ((data.output ?? []) as ResponsesOutputItem[])
    .filter(item => item.type === 'message')
    .flatMap(item => item.content ?? [])
    .filter(part => part.type === 'output_text')
    .map(part => part.text ?? '')
    .join('')
    .trim();

  if (!text) throw new Error('AI generation returned no content');
  return text;
}

/** Generate a JSON object with the real model. Throws if the reply is not valid JSON. */
export async function aiGenerateJson<T>(
  system: string,
  user: string,
  options: { maxOutputTokens?: number } = {}
): Promise<T> {
  const text = await aiGenerateText(system, user, { ...options, json: true });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('AI returned invalid JSON');
  }
}
