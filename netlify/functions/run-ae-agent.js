const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { runToolLoop } = require('./_responses');

// Shared with agents-sdk-run.js so both endpoints use the same AE system prompt.
const AE_INSTRUCTIONS = 'You are an Account Executive (AE) agent. Focus on closing deals, building relationships, and moving opportunities forward. Use the tools to act, then give a clear action plan with next steps.';

const AE_TOOLS = [
  {
    type: 'function',
    name: 'send_email',
    description: 'Queue a follow-up email to the contact (saved as a draft unless auto-send is enabled)',
    parameters: {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    type: 'function',
    name: 'schedule_meeting',
    description: 'Create a task to schedule a meeting or call with the contact',
    parameters: {
      type: 'object',
      properties: {
        contact_id: { type: 'string' },
        meeting_type: { type: 'string', enum: ['call', 'meeting', 'demo'] },
        proposed_times: { type: 'array', items: { type: 'string' } },
      },
      required: ['contact_id', 'meeting_type'],
    },
  },
  {
    type: 'function',
    name: 'update_deal_status',
    description: 'Update the deal status and next steps',
    parameters: {
      type: 'object',
      properties: { deal_id: { type: 'string' }, new_status: { type: 'string' }, next_steps: { type: 'string' } },
      required: ['deal_id', 'new_status'],
    },
  },
];

function buildHandlers({ contact, deal, user, autoSend }) {
  return {
    async send_email({ to, subject, body }) {
      if (!contact.email || String(to).toLowerCase() !== String(contact.email).toLowerCase()) {
        return { error: 'Emails may only be sent to the contact on file' };
      }
      const { error } = await supabase.from('emails').insert({
        contact_id: contact.id,
        from_email: process.env.SDR_FROM_EMAIL || 'sdr@smartcrm.ai',
        to_email: contact.email,
        subject,
        body_text: body,
        body_html: body,
        status: autoSend ? 'queued' : 'draft',
        is_inbound: false,
        agent_type: 'ae_agent',
        user_id: user.id,
      });
      if (error) return { error: `Failed to save email: ${error.message}` };
      return { success: true, status: autoSend ? 'queued' : 'draft' };
    },
    async schedule_meeting({ meeting_type, proposed_times }) {
      const { error } = await supabase.from('tasks').insert({
        contact_id: contact.id,
        title: `Schedule ${meeting_type} with ${contact.name || 'contact'}`,
        description: `Proposed times: ${(proposed_times || []).join(', ') || 'none provided'}`,
        priority: 'high',
        status: 'open',
        created_by: 'ae-agent',
      });
      if (error) return { error: `Failed to create task: ${error.message}` };
      return { success: true };
    },
    async update_deal_status({ deal_id, new_status, next_steps }) {
      if (!deal || deal.id !== deal_id) return { error: 'Deal not found for this contact' };
      const { error } = await supabase
        .from('deals')
        .update({ stage: new_status, notes: next_steps || deal.notes, updated_at: new Date().toISOString() })
        .eq('id', deal.id)
        .eq('user_id', user.id);
      if (error) return { error: `Failed to update deal: ${error.message}` };
      return { success: true };
    },
  };
}

exports.handler = withAuth(async (event, user) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }
  const { contactId, autoSend } = body;
  if (!contactId) return errorResponse(400, 'contactId is required');

  try {
    const { data: contact, error: contactError } = await supabase
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (contactError || !contact) return errorResponse(404, 'Contact not found');

    const { data: deal } = await supabase
      .from('deals')
      .select('*')
      .eq('contact_id', contactId)
      .eq('user_id', user.id)
      .maybeSingle();

    const { data: memory } = await supabase
      .from('agent_memory')
      .select('*')
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false })
      .limit(10);

    const result = await runToolLoop({
      tier: 'ae',
      instructions: AE_INSTRUCTIONS,
      input: buildAEAgentPrompt(contact, deal, memory || []),
      tools: AE_TOOLS,
      handlers: buildHandlers({ contact, deal, user, autoSend: autoSend === true }),
      maxTurns: 5,
      maxOutputTokens: 6000,
    });

    const response = result.text || 'No response generated';

    try {
      await supabase.from('agent_runs').insert({
        agent_id: 'ae-agent',
        contact_id: contactId,
        user_id: user.id,
        status: 'completed',
        output_data: { summary: response.substring(0, 500), toolCalls: result.toolCalls.map((t) => ({ name: t.name, error: t.error || null })) },
        completed_at: new Date().toISOString(),
      });
    } catch (_logErr) {
      console.warn('Failed to log AE agent run:', _logErr);
    }

    await supabase
      .from('contacts')
      .update({ pipeline_stage: 'relationship_building', updated_at: new Date().toISOString() })
      .eq('id', contactId)
      .eq('user_id', user.id);

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        success: true,
        contactId,
        response: response.substring(0, 500),
        actions: result.toolCalls.map((t) => ({ tool: t.name, ok: !t.error, error: t.error || undefined })),
        executedAt: new Date().toISOString(),
      }),
    };
  } catch (error) {
    console.error('AE Agent execution failed:', error);
    try {
      await supabase.from('agent_runs').insert({
        agent_id: 'ae-agent',
        contact_id: contactId,
        user_id: user.id,
        status: 'failed',
        error_message: error.message,
        completed_at: new Date().toISOString(),
      });
    } catch (_logErr) {
      console.warn('Failed to log AE agent error:', _logErr);
    }
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    return errorResponse(status === 401 ? 502 : status, `AE agent execution failed: ${error.message}`);
  }
});

function buildAEAgentPrompt(contact, deal, memory) {
  let prompt = `You are an Account Executive (AE) agent following up with a qualified lead.

Contact Information:
- Name: ${contact.name || 'Unknown'}
- Email: ${contact.email || 'Not provided'}
- Company: ${contact.company || 'Not provided'}
- Title: ${contact.title || 'Not provided'}
- Status: ${contact.lead_status || 'Unknown'}
- Interest Level: ${contact.interest_level || 'Unknown'}

`;

  if (deal) {
    prompt += `Deal Information:
- Deal Name: ${deal.name || 'Unnamed Deal'}
- Value: ${deal.value || 'Not specified'}
- Stage: ${deal.stage || 'Not specified'}
- Close Date: ${deal.close_date || 'Not specified'}

`;
  }

  if (memory && memory.length > 0) {
    prompt += `Recent Interaction History:
${memory.slice(0, 5).map(m => `- ${new Date(m.created_at).toLocaleDateString()}: ${m.type} - ${m.content?.substring(0, 100) || 'No content'}`).join('\n')}

`;
  }

  prompt += `Your Goals as AE Agent:
1. Build strong relationship with the contact
2. Understand their specific needs and pain points
3. Move the deal forward toward closure
4. Schedule meetings or calls when appropriate
5. Provide value through insights and solutions

Current Task: Execute appropriate follow-up actions based on the contact's status and history. Use the available tools to send emails, schedule meetings, or update deal status as needed.

Focus on being helpful, professional, and closing-oriented while maintaining relationship-building approach.`;

  return prompt;
}

exports.AE_INSTRUCTIONS = AE_INSTRUCTIONS;
exports.buildAEAgentPrompt = buildAEAgentPrompt;
