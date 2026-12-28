/**
 * crm-integration: persists Product Intelligence output into the user's own CRM tables
 * (crm_products, crm_sales_opportunities, crm_automated_workflows) through a
 * user-scoped Supabase client, so RLS applies.
 * Body: { action, ... } where action is one of
 *   create-setup (product + opportunity + workflow in ONE database transaction) |
 *   create-product | create-opportunity | create-workflow |
 *   execute-workflow-step | get-workflow | validate-connection
 * Workflow steps only record status/timestamps; this function performs no external
 * action (no email, call or SMS is sent). Third-party CRM connections are not supported.
 */
const { withAuth } = require('./_auth');
const { getUserClient } = require('./_supabaseClient');
const { parseBody, clean, json, errorResponse, AiError, num } = require('./_aiJson');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKFLOW_STATUS = ['pending', 'active', 'completed', 'paused'];
const STEP_TYPES = ['email', 'call', 'sms', 'task', 'meeting'];
const STEP_STATUS = ['pending', 'completed', 'failed', 'skipped'];
const EXEC_STATUS = ['completed', 'failed', 'skipped'];
const MAX_STEPS = 100;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const uuid = (v, field) => {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new AiError(400, `${field} must be a valid id`);
  return v;
};
const strList = (v, max, len) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max).map((x) => clean(x, len)) : []);
const isoOrNull = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new AiError(400, 'Invalid date');
  return d.toISOString();
};

function dbFail(error) {
  console.error('crm-integration database error', error && error.code);
  return new AiError(500, 'Database error');
}

const productOut = (r) => ({
  id: r.id, name: r.name, category: r.category || '', description: r.description || '',
  pricing: r.pricing || undefined, features: r.features || [], targetMarket: r.target_market || '',
  competitors: r.competitors || [], analysisId: r.analysis_id || '',
});
const opportunityOut = (r) => ({
  id: r.id, productId: r.product_id, contactIds: r.contact_ids || [], value: Number(r.value),
  probability: Number(r.probability), stage: r.stage, expectedCloseDate: r.expected_close_date || undefined,
  generatedContent: r.generated_content || undefined, analysisId: r.analysis_id || '',
});
const workflowOut = (r) => ({
  id: r.id, opportunityId: r.opportunity_id, status: r.status, steps: r.steps || [],
  currentStep: r.current_step, createdAt: r.created_at, updatedAt: r.updated_at,
});

function productRow(user, body) {
  const p = isObj(body.product) ? body.product : null;
  const name = p && clean(p.name, 200);
  if (!name) throw new AiError(400, 'product.name is required');
  return {
    user_id: user.id, name,
    category: clean(p.category, 150), description: clean(p.description, 2000),
    pricing: isObj(p.pricing) ? p.pricing : null,
    features: strList(p.features, 30, 300), target_market: clean(p.targetMarket, 500),
    competitors: strList(p.competitors, 30, 200), analysis_id: clean(p.analysisId, 100) || null,
  };
}

async function createProduct(db, user, body) {
  const row = productRow(user, body);
  const { data, error } = await db.from('crm_products').insert(row).select().maybeSingle();
  if (error || !data) throw dbFail(error);
  return productOut(data);
}

function opportunityFields(user, o, productId) {
  const value = Number(o.value);
  const probability = Number(o.probability);
  if (!Number.isFinite(value) || value < 0) throw new AiError(400, 'opportunity.value must be a non-negative number');
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) throw new AiError(400, 'opportunity.probability must be between 0 and 1');
  const stage = clean(o.stage, 60);
  if (!stage) throw new AiError(400, 'opportunity.stage is required');
  const row = {
    user_id: user.id, contact_ids: strList(o.contactIds, 200, 64), value, probability, stage,
    expected_close_date: isoOrNull(o.expectedCloseDate),
    generated_content: isObj(o.generatedContent) ? o.generatedContent : null,
    analysis_id: clean(o.analysisId, 100) || null,
  };
  if (productId) row.product_id = productId;
  return row;
}

async function createOpportunity(db, user, body) {
  const o = isObj(body.opportunity) ? body.opportunity : null;
  if (!o) throw new AiError(400, 'opportunity is required');
  const productId = uuid(o.productId, 'opportunity.productId');
  const row = opportunityFields(user, o, productId);

  const { data: product, error: pErr } = await db.from('crm_products').select('id').eq('id', productId).maybeSingle();
  if (pErr) throw dbFail(pErr);
  if (!product) throw new AiError(404, 'Product not found');

  const { data, error } = await db.from('crm_sales_opportunities').insert(row).select().maybeSingle();
  if (error || !data) throw dbFail(error);
  return opportunityOut(data);
}

function validateSteps(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_STEPS) throw new AiError(400, `workflow.steps must be an array of at most ${MAX_STEPS}`);
  const seen = new Set();
  return raw.map((s) => {
    if (!isObj(s)) throw new AiError(400, 'Each step must be an object');
    const id = clean(s.id, 80);
    if (!id || seen.has(id)) throw new AiError(400, 'Each step needs a unique id');
    seen.add(id);
    if (!STEP_TYPES.includes(s.type)) throw new AiError(400, 'Invalid step type');
    const status = s.status === undefined ? 'pending' : s.status;
    if (!STEP_STATUS.includes(status)) throw new AiError(400, 'Invalid step status');
    const step = { id, type: s.type, status };
    const scheduledFor = isoOrNull(s.scheduledFor);
    if (scheduledFor) step.scheduledFor = scheduledFor;
    const completedAt = isoOrNull(s.completedAt);
    if (completedAt) step.completedAt = completedAt;
    if (clean(s.contentId, 100)) step.contentId = clean(s.contentId, 100);
    if (clean(s.contactId, 100)) step.contactId = clean(s.contactId, 100);
    if (clean(s.notes, 500)) step.notes = clean(s.notes, 500);
    return step;
  });
}

function workflowFields(user, w) {
  const status = w.status === undefined ? 'pending' : w.status;
  if (!WORKFLOW_STATUS.includes(status)) throw new AiError(400, 'Invalid workflow status');
  const steps = validateSteps(w.steps);
  return {
    user_id: user.id, status, steps,
    current_step: num(w.currentStep, 0, Math.max(steps.length, 0), 0),
  };
}

async function createWorkflow(db, user, body) {
  const w = isObj(body.workflow) ? body.workflow : null;
  if (!w) throw new AiError(400, 'workflow is required');
  const opportunityId = uuid(w.opportunityId, 'workflow.opportunityId');
  const fields = workflowFields(user, w);

  const { data: opp, error: oErr } = await db.from('crm_sales_opportunities').select('id').eq('id', opportunityId).maybeSingle();
  if (oErr) throw dbFail(oErr);
  if (!opp) throw new AiError(404, 'Opportunity not found');

  const row = { ...fields, opportunity_id: opportunityId };
  const { data, error } = await db.from('crm_automated_workflows').insert(row).select().maybeSingle();
  if (error || !data) throw dbFail(error);
  return workflowOut(data);
}

// All-or-nothing setup: one Postgres function inserts the product, opportunity and workflow in a
// single transaction under the caller's RLS, so a failure at any step leaves nothing behind.
async function createSetup(db, user, body) {
  const o = isObj(body.opportunity) ? body.opportunity : null;
  const w = isObj(body.workflow) ? body.workflow : null;
  if (!o) throw new AiError(400, 'opportunity is required');
  if (!w) throw new AiError(400, 'workflow is required');
  // user_id is not sent: the function takes it from auth.uid() under the caller's JWT.
  const withoutUser = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'user_id'));
  const { data, error } = await db.rpc('cf_create_crm_setup', {
    p_product: withoutUser(productRow(user, body)),
    p_opportunity: withoutUser(opportunityFields(user, o)),
    p_workflow: withoutUser(workflowFields(user, w)),
  });
  if (error || !data || !data.product || !data.opportunity || !data.workflow) throw dbFail(error);
  return {
    product: productOut(data.product),
    opportunity: opportunityOut(data.opportunity),
    workflow: workflowOut(data.workflow),
  };
}

async function loadWorkflow(db, workflowId) {
  const { data, error } = await db.from('crm_automated_workflows').select('*').eq('id', workflowId).maybeSingle();
  if (error) throw dbFail(error);
  if (!data) throw new AiError(404, 'Workflow not found');
  return data;
}

async function executeStep(db, body) {
  const workflowId = uuid(body.workflowId, 'workflowId');
  const stepId = clean(body.stepId, 80);
  if (!stepId) throw new AiError(400, 'stepId is required');
  const newStatus = body.status === undefined ? 'completed' : body.status;
  if (!EXEC_STATUS.includes(newStatus)) throw new AiError(400, 'status must be completed, failed or skipped');

  const wf = await loadWorkflow(db, workflowId);
  const steps = Array.isArray(wf.steps) ? wf.steps : [];
  const idx = steps.findIndex((s) => s && s.id === stepId);
  if (idx === -1) throw new AiError(404, 'Step not found');
  if (steps[idx].status !== 'pending') throw new AiError(409, 'Step has already been recorded');

  const now = new Date().toISOString();
  const updatedStep = { ...steps[idx], status: newStatus, completedAt: now };
  const nextSteps = steps.map((s, i) => (i === idx ? updatedStep : s));
  const nextPending = nextSteps.findIndex((s) => s.status === 'pending');
  const patch = {
    steps: nextSteps,
    current_step: nextPending === -1 ? nextSteps.length : nextPending,
    status: nextPending === -1 ? 'completed' : wf.status === 'pending' ? 'active' : wf.status,
    updated_at: now,
  };
  // Match on the previous updated_at so two concurrent updates cannot overwrite each other.
  const { data, error } = await db.from('crm_automated_workflows')
    .update(patch).eq('id', workflowId).eq('updated_at', wf.updated_at).select('id');
  if (error) throw dbFail(error);
  if (!data || data.length === 0) throw new AiError(409, 'Workflow was modified, please retry');
  return updatedStep;
}

const handler = async (event, user) => {
  try {
    const body = parseBody(event);
    if (body.action === 'validate-connection') {
      return json(501, { error: 'CRM connection validation is not supported' });
    }
    const authHeader = event.headers.authorization || event.headers.Authorization;
    const db = getUserClient(authHeader);
    switch (body.action) {
      case 'create-setup': return json(200, await createSetup(db, user, body));
      case 'create-product': return json(200, { product: await createProduct(db, user, body) });
      case 'create-opportunity': return json(200, { opportunity: await createOpportunity(db, user, body) });
      case 'create-workflow': return json(200, { workflow: await createWorkflow(db, user, body) });
      case 'execute-workflow-step': return json(200, { step: await executeStep(db, body) });
      case 'get-workflow': return json(200, { workflow: workflowOut(await loadWorkflow(db, uuid(body.workflowId, 'workflowId'))) });
      default: throw new AiError(400, 'Unknown action');
    }
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAuth(handler);
