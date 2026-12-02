const { supabase } = require('./_supabaseClient');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { validateContactId, parseBody } = require('./_validation');
const { callOpenAI, parseJSONResponse } = require('./_fetchWithRetry');
const { serverError } = require('./_errors');
const { withUntrustedNotice, stripTags, singleLine, textToSafeHtml } = require('./_untrusted');
const { createLogger, generateCorrelationId } = require('./_logger');

const log = createLogger('trigger-autopilot');

const MAX_FOLLOW_UPS = 5;
const FOLLOW_UP_DELAYS_HOURS = [24, 48, 72, 120, 168];

function getNextFollowUpDelay(followUpCount) {
  const idx = Math.min(followUpCount, FOLLOW_UP_DELAYS_HOURS.length - 1);
  return FOLLOW_UP_DELAYS_HOURS[idx];
}

function isWithinBusinessHours(timezone) {
  try {
    const now = new Date();
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'America/New_York',
      hour: 'numeric',
      hour12: false,
    }).format(now);
    const hour = parseInt(hourStr);
    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'America/New_York',
      weekday: 'short',
    }).format(now);
    if (day === 'Sat' || day === 'Sun') return false;
    return hour >= 8 && hour < 18;
  } catch {
    return true;
  }
}

async function checkDailyRateLimit(contactId, maxPerDay) {
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from('emails')
    .select('*', { count: 'exact', head: true })
    .eq('contact_id', contactId)
    .eq('is_inbound', false)
    .gte('created_at', oneDayAgo);
  return (count || 0) < (maxPerDay || 3);
}

async function checkDuplicateEmail(contactId, stage) {
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { data } = await supabase
    .from('emails')
    .select('id')
    .eq('contact_id', contactId)
    .eq('agent_type', stage)
    .gte('created_at', oneHourAgo)
    .limit(1);
  return data && data.length > 0;
}

async function logAgentActivity(contactId, userId, stateId, level, message) {
  await supabase.from('agent_logs').insert({
    contact_id: contactId,
    user_id: userId || null,
    agent_type: 'sdr',
    level,
    message,
    autopilot_state_id: stateId || null,
    metadata: {
      state: 'sdr_outreach',
      event: level === 'error' ? 'ERROR' : 'OUTREACH_SENT',
    },
  }).catch(() => {});
}

async function generateEmailWithAI(contact, stage, followUpCount, persona, customInstructions) {
  // BYOK: the contact's owner pays with their own OpenAI key (also for background runs).
  const ownerId = contact.user_id;
  const model = process.env.SMARTCRM_MODEL || 'gpt-5.2';
  const contactName = contact.firstname || contact.name || 'there';
  const company = contact.company || 'your company';
  const title = contact.title || '';

  let stagePrompt = '';
  if (stage === 'cold_email') {
    stagePrompt = `Generate a personalized cold email to ${contactName}${title ? ` (${title})` : ''} at ${company}.
The cold email should:
- Have an attention-grabbing subject line
- Open with something relevant to them or their company
- Clearly articulate value proposition
- Include a soft call-to-action (not pushy)
- Be concise (under 150 words)
- Sound human, not templated`;
  } else if (stage === 'follow_up') {
    const followUpNum = followUpCount + 1;
    const urgency = followUpNum >= 3 ? 'Be more direct and create mild urgency.' : '';
    const lastChance = followUpNum >= MAX_FOLLOW_UPS
      ? 'This is the final follow-up. Give them an easy out if not interested.'
      : '';
    stagePrompt = `Generate follow-up email #${followUpNum} to ${contactName} at ${company}.
Previous outreach has not received a response yet.
The follow-up should:
- Reference previous outreach without being annoying
- Provide new value or a different angle
- Keep it short and respectful
- Ask a specific question to encourage a response
${urgency}
${lastChance}`;
  } else if (stage === 're_engagement') {
    stagePrompt = `Generate a re-engagement email to ${contactName} at ${company}.
This contact has gone cold after previous interactions.
The re-engagement should:
- Acknowledge the gap in communication
- Share something new or timely
- Be warm and non-pressuring
- Offer a clear, low-commitment next step`;
  } else if (stage === 'win_back') {
    stagePrompt = `Generate a win-back email to ${contactName} at ${company}.
This contact was previously interested but the deal was lost.
The win-back should:
- Acknowledge their previous interest
- Share what has changed or improved
- Offer a compelling reason to re-engage
- Be concise and respectful of their time`;
  }

  const personaBlock = persona
    ? `\nYou are writing as the "${persona}" persona. Match the tone and style of this persona.`
    : '';
  const instructionsBlock = customInstructions
    ? `\nAdditional instructions: ${customInstructions}`
    : '';

  const prompt = `${stagePrompt}

Contact details: ${JSON.stringify({
    name: contactName, company, title,
    email: contact.email, industry: contact.industry, notes: contact.notes,
    tags: contact.tags, interestLevel: contact.interestlevel, status: contact.status,
  })}
${personaBlock}${instructionsBlock}

Return JSON with "subject" and "body" fields only.`;

  const content = await callOpenAI(
    [
      { role: 'system', content: withUntrustedNotice('You are an expert SDR (Sales Development Representative) AI. Generate personalized, human-sounding sales emails. Always return valid JSON with "subject" and "body" fields.') },
      { role: 'user', content: prompt },
    ],
    { userId: ownerId, model, temperature: 0.7, maxTokens: 1000 }
  );

  return parseJSONResponse(content, {
    subject: `Quick note for ${contactName}`,
    body: content,
  });
}

async function runAutopilotStep(contact, settings) {
  const { data: existingState } = await supabase
    .from('autopilot_state')
    .select('*')
    .eq('lead_id', contact.id)
    .eq('agent_type', 'sdr_autopilot')
    .maybeSingle();

  let state = existingState;
  if (!state) {
    const { data: newState, error } = await supabase
      .from('autopilot_state')
      .insert({
        lead_id: contact.id,
        agent_type: 'sdr_autopilot',
        status: 'active',
        current_stage: 'cold_email',
        follow_up_count: 0,
        total_emails_sent: 0,
        persona_id: settings.persona_id,
        user_id: settings.user_id || null,
        next_action_at: new Date().toISOString(),
        state_json: { initialized: true },
      })
      .select()
      .maybeSingle();
    if (error) {
      // A concurrent request may have created it first (unique index on lead_id, agent_type): re-read.
      const { data: raced } = await supabase.from('autopilot_state').select('*')
        .eq('lead_id', contact.id).eq('agent_type', 'sdr_autopilot').maybeSingle();
      if (!raced) throw error;
      state = raced;
    } else {
      state = newState;
    }
  }

  if (['paused', 'stopped', 'completed'].includes(state.status)) {
    return { skipped: true, reason: `Autopilot is ${state.status}` };
  }

  if (settings.respect_business_hours && !isWithinBusinessHours(settings.timezone)) {
    return { skipped: true, reason: 'Outside business hours' };
  }

  if (!(await checkDailyRateLimit(contact.id, settings.max_emails_per_day))) {
    return { skipped: true, reason: 'Daily rate limit reached' };
  }

  if (state.last_reply_at) {
    const replyAge = Date.now() - new Date(state.last_reply_at).getTime();
    if (replyAge < 24 * 60 * 60 * 1000) {
      return { skipped: true, reason: 'Contact replied recently, waiting for human review' };
    }
  }

  const stage = state.current_stage || 'cold_email';
  const followUpCount = state.follow_up_count || 0;

  if (stage === 'follow_up' && followUpCount >= MAX_FOLLOW_UPS) {
    await supabase
      .from('autopilot_state')
      .update({
        status: 'completed',
        state_json: { ...state.state_json, completed_reason: 'max_follow_ups_reached' },
        updated_at: new Date().toISOString(),
      })
      .eq('id', state.id);
    await logAgentActivity(contact.id, state.user_id, state.id, 'info',
      `Autopilot completed: max follow-ups (${MAX_FOLLOW_UPS}) reached.`);
    return { done: true, reason: 'Max follow-ups reached' };
  }

  if (await checkDuplicateEmail(contact.id, stage)) {
    return { skipped: true, reason: 'Duplicate email detected within the last hour' };
  }

  const delayHours = getNextFollowUpDelay(stage === 'cold_email' ? 0 : followUpCount);
  const nextActionAt = new Date(Date.now() + delayHours * 60 * 60 * 1000).toISOString();
  const nextStage = stage === 'cold_email' ? 'follow_up' : stage;
  const nextFollowUp = stage === 'cold_email' ? 0 : followUpCount + 1;

  // Atomic claim: advance the state only if nobody else has moved it since we read it
  // (UPDATE ... WHERE id = $1 AND current_stage = $2 AND follow_up_count = $3). Two concurrent runs can
  // therefore never both queue the same step; the loser skips.
  let claim = supabase.from('autopilot_state').update({
    current_stage: nextStage,
    follow_up_count: nextFollowUp,
    total_emails_sent: (state.total_emails_sent || 0) + 1,
    last_email_sent_at: new Date().toISOString(),
    messages_sent: (state.messages_sent || 0) + 1,
    next_action_at: nextActionAt,
    updated_at: new Date().toISOString(),
  }).eq('id', state.id).eq('status', 'active');
  claim = state.current_stage == null ? claim.is('current_stage', null) : claim.eq('current_stage', state.current_stage);
  claim = state.follow_up_count == null ? claim.is('follow_up_count', null) : claim.eq('follow_up_count', state.follow_up_count);
  const { data: claimed, error: claimError } = await claim.select('id');
  if (claimError) throw claimError;
  if (!claimed || claimed.length === 0) return { skipped: true, reason: 'Another run is already processing this step' };

  const revertClaim = async () => { try { await supabase.from('autopilot_state').update({
    current_stage: state.current_stage == null ? null : state.current_stage,
    follow_up_count: state.follow_up_count == null ? null : state.follow_up_count,
    total_emails_sent: state.total_emails_sent || 0,
    messages_sent: state.messages_sent || 0,
    next_action_at: state.next_action_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('id', state.id); } catch { /* best effort */ } };

  let emailContent;
  try {
    emailContent = await generateEmailWithAI(
      contact, stage, followUpCount,
      settings.persona_id,
      settings.notes || settings.custom_instructions
    );
  } catch (err) {
    await revertClaim();
    throw err;
  }

  // Model output is untrusted: no markup, single-line subject.
  const subject = singleLine(stripTags(emailContent.subject), 200) || `Quick note for ${contact.firstname || contact.name || 'you'}`;
  const bodyText = stripTags(emailContent.body).slice(0, 10000);
  if (!bodyText.trim() || !contact.email) {
    await revertClaim();
    return { skipped: true, reason: 'No usable email content or recipient' };
  }
  emailContent = { subject, body: bodyText };

  // The first touch is saved as a draft unless the autopilot settings explicitly enable auto-send.
  const autoSend = settings.auto_send === true;
  const emailStatus = stage === 'cold_email' && !autoSend ? 'draft' : 'queued';

  const { error: emailError } = await supabase.from('emails').insert({
    contact_id: contact.id,
    to_email: contact.email,
    subject: emailContent.subject,
    body_html: textToSafeHtml(emailContent.body),
    body_text: emailContent.body,
    status: emailStatus,
    agent_type: stage,
    autopilot_state_id: state.id,
    is_inbound: false,
    user_id: state.user_id || settings.user_id || null,
  });
  if (emailError) {
    await revertClaim();
    throw emailError;
  }

  await supabase.from('autopilot_state').update({
    state_json: { ...state.state_json, last_subject: emailContent.subject, last_stage: stage },
    updated_at: new Date().toISOString(),
  }).eq('id', state.id);

  await supabase.from('contact_agent_settings').update({
    current_step: (settings.current_step || 0) + 1,
    last_sent_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('contact_id', contact.id);

  await logAgentActivity(contact.id, state.user_id, state.id, 'info',
    `[${stage}] Email queued: "${emailContent.subject}" | Next action in ${delayHours}h`);

  return {
    success: true,
    stage,
    followUpCount: nextFollowUp,
    subject: emailContent.subject,
    nextActionAt,
    emailQueued: emailStatus === 'queued',
    emailStatus,
  };
}

exports.handler = withAuthQuota(async (event, user) => {
  log.setCorrelationId(generateCorrelationId());

  const body = parseBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  const { contactId } = body;
  const idErr = validateContactId(contactId);
  if (idErr) return errorResponse(400, idErr);

  try {
    const { data: contact } = await supabase
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (!contact) return errorResponse(404, 'Contact not found');

    const { data: settings } = await supabase
      .from('contact_agent_settings')
      .select('*')
      .eq('contact_id', contactId)
      .maybeSingle();
    if (!settings) return errorResponse(400, 'No agent settings found');

    if (!settings.autopilot_enabled && !settings.is_enabled) {
      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify({ skipped: true, reason: 'Autopilot disabled' }),
      };
    }

    const result = await runAutopilotStep(contact, settings);

    log.info('Autopilot triggered', { contactId, result: result.skipped ? 'skipped' : 'executed' });

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({ contactId, result }),
    };
  } catch (err) {
    return serverError('trigger-autopilot', err, { message: 'Failed to trigger autopilot', meta: { contactId } });
  }
});
