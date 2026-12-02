const { withAuth, CORS_HEADERS } = require('./_auth');
const { OUTBOUND_PERSONAS } = require('./_personas');

/**
 * Returns the 30 outbound personas (catalog is static; auth is still required so the
 * system prompts are not public). `systemPrompt` is omitted unless includePrompts is true.
 */
exports.handler = withAuth(async (event) => {
  let includePrompts = false;
  try {
    includePrompts = JSON.parse(event.body || '{}').includePrompts === true;
  } catch {
    includePrompts = false;
  }
  const personas = OUTBOUND_PERSONAS.map(({ systemPrompt, ...rest }) => (includePrompts ? { ...rest, systemPrompt } : rest));
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify({ personas }) };
});
