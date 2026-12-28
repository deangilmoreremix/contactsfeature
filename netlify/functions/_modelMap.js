/**
 * Maps SmartCRM's model names onto real OpenAI API models.
 *
 * The app (and its model picker) uses "gpt-5.2-thinking" and "gpt-5.2-instant" as task tiers, but the
 * OpenAI API has no models with those ids (`model_not_found`). Both are `gpt-5.2` with a different
 * reasoning effort, so they are translated here, at the point a request is built.
 *
 *   gpt-5.2-thinking -> gpt-5.2 + reasoning effort "medium"  (deeper analysis, SDR / autopilot)
 *   gpt-5.2-instant  -> gpt-5.2 + reasoning effort "none"    (fast summaries / UI helpers)
 *
 * Any other id (gpt-5.2, gpt-5.2-pro, ...) is passed through untouched.
 */
const TIERS = {
  'gpt-5.2-thinking': { model: 'gpt-5.2', effort: 'medium' },
  'gpt-5.2-instant': { model: 'gpt-5.2', effort: 'none' },
  'gpt-5.1-thinking': { model: 'gpt-5.2', effort: 'medium' },
  'gpt-5.1-instant': { model: 'gpt-5.2', effort: 'none' },
};

/** Resolve a SmartCRM model name to { model, effort? }. */
function resolveApiModel(name) {
  return TIERS[name] || { model: name };
}

/** Mutate a Responses API payload: real model id + reasoning effort (unless the caller set one). */
function applyResponsesModel(payload) {
  const t = TIERS[payload.model];
  if (!t) return payload;
  payload.model = t.model;
  if (!payload.reasoning) payload.reasoning = { effort: t.effort };
  return payload;
}

/** Mutate a Chat Completions payload: real model id + reasoning_effort (unless the caller set one). */
function applyChatModel(payload) {
  const t = TIERS[payload.model];
  if (!t) return payload;
  payload.model = t.model;
  if (!payload.reasoning_effort) payload.reasoning_effort = t.effort;
  return payload;
}

/** Spreadable `{ model, reasoning? }` for a hand-built Responses API body. */
function responsesModelFields(name) {
  const t = resolveApiModel(name);
  return t.effort ? { model: t.model, reasoning: { effort: t.effort } } : { model: t.model };
}

/** Spreadable `{ model, reasoning_effort? }` for a hand-built Chat Completions body. */
function chatModelFields(name) {
  const t = resolveApiModel(name);
  return t.effort ? { model: t.model, reasoning_effort: t.effort } : { model: t.model };
}

module.exports = {
  TIERS,
  resolveApiModel,
  applyResponsesModel,
  applyChatModel,
  responsesModelFields,
  chatModelFields,
};
