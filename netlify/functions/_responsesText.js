/**
 * Helpers for functions that call the OpenAI Responses API with fetch.
 * GPT-5.x reasoning models reject `temperature`, so callers must not send it.
 */

const DEFAULT_MODEL = process.env.SMARTCRM_MODEL || 'gpt-5.2';
const THINKING_MODEL = process.env.SMARTCRM_THINKING_MODEL || 'gpt-5.2-thinking';

/**
 * Extract the assistant text from a Responses API payload.
 * output[] can start with a reasoning item and message content items are
 * `output_text` (never `text`), so scan rather than index.
 */
function getResponsesText(data) {
  if (!data) return '';
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  const parts = [];
  for (const item of data.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if ((c.type === 'output_text' || c.type === 'text') && c.text) parts.push(c.text);
    }
  }
  return parts.join('');
}

/** Extract and JSON.parse the assistant text. Throws a clear error if empty/invalid. */
function getResponsesJson(data) {
  const text = getResponsesText(data);
  if (!text) throw new Error('No text output found in OpenAI response');
  try {
    return JSON.parse(text);
  } catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    return JSON.parse(candidate);
  }
}

/**
 * `text.format: json_object` is rejected (HTTP 400) unless the word "json" appears in the *input*
 * messages; `instructions` do not count. Append a one-line reminder when the prompt lacks it.
 */
function jsonInput(input) {
  const text = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  if (/json/i.test(text)) return input;
  return `${typeof input === 'string' ? input : text}\n\nRespond with a single valid JSON object.`;
}

module.exports = { DEFAULT_MODEL, THINKING_MODEL, getResponsesText, getResponsesJson, jsonInput };
