/**
 * deal-heatmap: AI deal risk for one deal (or the user's open deals).
 *
 * POST { dealId: uuid, demo?: true }  -> assess + persist
 * 200  { dealId, risk_score: 0-100, reason, next_action,
 *        factors: { replyFrequency, stageDuration, objections, baselineScore, stage },
 *        persisted: boolean, persist_error?: string, demo? }
 * POST { list: true }                 -> 200 { deals: HeatmapDeal[] } (open deals of the user's contacts)
 *
 * Ownership: deals have no user_id, so a deal belongs to the user when deals.contact_id points at a
 * contacts row with user_id = caller. Foreign and missing deals both answer 404.
 * Tables: deals (read, update risk_* columns), contacts (read). AI: Responses API, "thinking" tier.
 * Demo: body.demo === true or a demo contact record -> deterministic flagged output, no AI call, no write.
 */
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { failure } = require('./_errors');
const { withAuthQuota } = require('./_quota');
const { supabase } = require('./_supabaseClient');
const { isDemoRequest } = require('./_demo');
const { createResponse } = require('./_responses');
const { loadDealContext, assessDealRisk, computeRiskFactors } = require('../../lib/heatmap/computeDealRisk');
const { persistDealRisk } = require('../../lib/heatmap/updateDealRisk');
const { getDealsWithRisk } = require('../../lib/heatmap/getDealsWithRisk');
const { isDemoRecord, isUuid } = require('../../lib/memory/contactAccess');

const json = (statusCode, body) => ({ statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) });

function statusFor(e) {
  if (e && (e.name === 'HeatmapError' || e.name === 'AccessError') && e.statusCode) return e.statusCode;
  if (e && e.statusCode === 429) return 429;
  if (e && e.statusCode >= 400) return 502; // upstream (OpenAI) failure; never surface as the user's 401/403
  return 500;
}

// Responses API structured-output call, injected into the lib so it never touches the OpenAI SDK.
// BYOK: runs with the key of the user the request is for.
const generateFor = (userId) => async (prompt, schema) => {
  const res = await createResponse({ userId, tier: 'thinking', input: prompt, jsonSchema: schema, maxOutputTokens: 4000 });
  return res.json;
};

function demoResult(dealId, deal) {
  const factors = computeRiskFactors(deal || { days_since_reply: 12, stage_stagnation: 9, objection_level: 4, stage: 'proposal' });
  return {
    dealId,
    risk_score: factors.baselineScore,
    reason: '[Demo data] Score is the deterministic baseline from reply gap, time in stage and objection level. No AI analysis was run.',
    next_action: '[Demo data] Send a short check-in and propose a call this week.',
    factors,
    persisted: false,
    demo: true,
  };
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return errorResponse(400, 'Invalid JSON body'); }
  if (!body || typeof body !== 'object') return errorResponse(400, 'Invalid JSON body');

  try {
    if (body.list === true && !isDemoRequest(body)) {
      const deals = await getDealsWithRisk({ db: supabase, userId: user.id });
      return json(200, { deals });
    }

    const dealId = typeof body.dealId === 'string' ? body.dealId.trim() : '';
    if (!dealId) return errorResponse(400, 'dealId is required');

    if (isDemoRequest(body)) return json(200, demoResult(dealId));
    if (!isUuid(dealId)) return errorResponse(400, 'dealId must be a valid deal UUID');

    const ctx = await loadDealContext(dealId, { db: supabase, userId: user.id });
    if (isDemoRecord(ctx.contact)) return json(200, demoResult(dealId, ctx.deal));

    const result = await assessDealRisk(ctx, { generate: generateFor(user.id) });
    const saved = await persistDealRisk(dealId, result, { db: supabase });

    return json(200, {
      dealId,
      risk_score: result.risk_score,
      reason: result.reason,
      next_action: result.next_action,
      factors: result.factors,
      persisted: saved.persisted,
      ...(saved.persisted ? {} : { persist_error: saved.persist_error }),
    });
  } catch (e) {
    const status = statusFor(e);
    return failure('deal-heatmap', e, 'Failed to compute deal risk', status);
  }
}, { free: (b) => b.list === true });
