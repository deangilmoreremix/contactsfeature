/**
 * Agent framework (src/services/agentFramework.ts) and agent service (src/services/agentService.ts).
 *
 * The framework loads an agent from `agent_metadata`, gathers CRM context, records an `agent_runs` row, calls the
 * OpenAI Responses API through `aiRespond` (the authenticated proxy), executes any function tool calls through
 * Netlify functions with the user's token and records the outcome. Everything external is mocked here:
 * a failing step must reject (and mark the run failed) rather than return a made-up response.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Result = { data?: unknown; error?: { message: string } | null };

/** Chainable, awaitable stand-in for a supabase-js query builder. */
function queryBuilder(result: Result | (() => Result)) {
  const resolve = () => (typeof result === 'function' ? result() : result);
  const b: any = {};
  for (const m of ['select', 'eq', 'order', 'limit', 'insert', 'update', 'delete']) b[m] = vi.fn(() => b);
  b.single = vi.fn(async () => resolve());
  b.maybeSingle = vi.fn(async () => resolve());
  b.then = (ok: (v: Result) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, fail);
  return b;
}

const tables: Record<string, any[]> = {};
const from = vi.fn((table: string) => {
  const next = tables[table]?.shift();
  if (!next) throw new Error(`unexpected supabase query on "${table}"`);
  return next;
});
const getSession = vi.fn();

vi.mock('../services/supabaseClient', () => ({
  supabase: { from: (t: string) => from(t), auth: { getSession: () => getSession() } },
}));
vi.mock('../services/logger.service', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../services/mcpAdapter', () => ({
  mcpAdapter: { getTool: vi.fn(async () => null), getOpenAITools: vi.fn(async () => []), executeTool: vi.fn() },
}));
const aiRespond = vi.fn();
vi.mock('../services/aiResponsesClient', () => ({ aiRespond: (...a: unknown[]) => aiRespond(...a) }));

import { agentFramework } from '../services/agentFramework';
import { agentService } from '../services/agentService';

const queue = (table: string, ...builders: any[]) => {
  tables[table] = [...(tables[table] ?? []), ...builders];
};

const agentRow = {
  id: 'ai-sdr-agent',
  name: 'AI SDR Agent',
  description: 'Turns contacts into booked meetings',
  tools: ['email-composer'],
  instructions: 'You are an SDR.',
  model: 'default',
  reasoning_effort: 'medium',
  recommended_ui_placement: 'contact-toolbar',
};
const contactRow = { id: 'contact-1', name: 'John Doe', company: 'Acme' };
const savedRun = { id: 'run-1', agent_id: 'ai-sdr-agent', status: 'running', created_at: new Date().toISOString() };

const aiText = (text: string, functionCalls: Array<{ callId: string; name: string; arguments: unknown }> = []) => ({
  text,
  functionCalls,
  responseId: 'resp_1',
  model: 'gpt-6.2-astra',
  citations: [],
});

/** Queue the supabase calls for one executeAgent run (agent lookup, contact, prior runs, insert run, update run). */
function queueRun(opts: { agent?: Result; contact?: Result; insert?: Result } = {}) {
  const updateRun = queryBuilder({ error: null });
  queue('agent_metadata', queryBuilder(opts.agent ?? { data: agentRow, error: null }));
  queue('contacts', queryBuilder(opts.contact ?? { data: contactRow, error: null }));
  queue('agent_runs', queryBuilder({ data: [], error: null })); // prior runs
  queue('agent_runs', queryBuilder(opts.insert ?? { data: savedRun, error: null })); // insert
  queue('agent_runs', updateRun); // final update
  return { updateRun };
}

const request = { agentId: 'ai-sdr-agent', contactId: 'contact-1', userId: 'user-1', input: { campaign_type: 'cold_outreach' } };

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  from.mockClear();
  aiRespond.mockReset();
  getSession.mockReset();
  getSession.mockResolvedValue({ data: { session: { access_token: 'tok-123' } } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('agentFramework.executeAgent', () => {
  it('runs the agent through the Responses API proxy and records a completed run', async () => {
    const { updateRun } = queueRun();
    aiRespond.mockResolvedValue(aiText('Outreach plan ready'));

    const result = await agentFramework.executeAgent(request);

    expect(result.run.status).toBe('completed');
    expect(result.response.output_text).toBe('Outreach plan ready');
    expect(result.updates).toEqual({ contacts: [], deals: [], insights: [], tags: [], tasks: [] });

    const [call] = aiRespond.mock.calls[0];
    expect(call.tier).toBe('default');
    expect(call.instructions).toContain('You are an SDR.');
    expect(call.instructions).toContain('John Doe'); // CRM context is part of the system prompt
    expect(call.input).toEqual([{ role: 'user', content: JSON.stringify(request.input) }]);
    expect(call).not.toHaveProperty('temperature'); // reasoning models: no sampling params
    expect(call).not.toHaveProperty('max_tokens');
    expect(call.maxOutputTokens).toBe(4000);

    expect(updateRun.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
    expect(updateRun.eq).toHaveBeenCalledWith('id', 'run-1');
  });

  it('inserts the run with the caller, contact and input', async () => {
    queueRun();
    const insertBuilder = tables['agent_runs'][1];
    aiRespond.mockResolvedValue(aiText('ok'));

    await agentFramework.executeAgent(request);

    expect(insertBuilder.insert).toHaveBeenCalledWith(
      expect.objectContaining({ agent_id: 'ai-sdr-agent', contact_id: 'contact-1', user_id: 'user-1', input_data: request.input, status: 'running' })
    );
  });

  it.each([
    ['high', 'thinking'],
    ['low', 'fast'],
    ['medium', 'default'],
  ])('maps reasoning effort %s to the %s tier', async (effort, tier) => {
    queueRun({ agent: { data: { ...agentRow, reasoning_effort: effort }, error: null } });
    aiRespond.mockResolvedValue(aiText('ok'));
    await agentFramework.executeAgent(request);
    expect(aiRespond.mock.calls[0][0].tier).toBe(tier);
  });

  it('turns structured JSON output into contact updates, tags and tasks', async () => {
    queueRun();
    aiRespond.mockResolvedValue(
      aiText(JSON.stringify({ contact_updates: { status: 'qualified' }, tags: ['hot'], tasks: [{ title: 'Call John' }] }))
    );

    const result = await agentFramework.executeAgent(request);

    expect(result.updates.contacts).toEqual([{ id: 'contact-1', updates: { status: 'qualified' } }]);
    expect(result.updates.tags).toEqual(['hot']);
    expect(result.updates.tasks).toEqual([{ title: 'Call John' }]);
  });

  describe('tool calls', () => {
    const toolCall = { callId: 'call_1', name: 'email-composer', arguments: { contact: { name: 'John Doe' }, purpose: 'introduction' } };

    it('exposes the agent tools to the model and runs requested tools with the user token', async () => {
      queueRun();
      aiRespond.mockResolvedValue(aiText('Drafted', [toolCall]));
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ subject: 'Hi' }) });
      vi.stubGlobal('fetch', fetchMock);

      const result = await agentFramework.executeAgent(request);

      expect(aiRespond.mock.calls[0][0].functions.map((f: { name: string }) => f.name)).toEqual(['email-composer']);
      expect(fetchMock).toHaveBeenCalledWith('/.netlify/functions/email-composer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-123' },
        body: JSON.stringify(toolCall.arguments),
      });
      expect(result.run.status).toBe('completed');
    });

    it('records the run as completed even when an individual tool fails', async () => {
      const { updateRun } = queueRun();
      aiRespond.mockResolvedValue(aiText('Partial', [toolCall]));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, statusText: 'Server Error', json: async () => ({ error: 'boom' }) }));

      const result = await agentFramework.executeAgent(request);

      expect(result.run.status).toBe('completed');
      expect(updateRun.update).toHaveBeenCalledWith(
        expect.objectContaining({ tool_calls: [expect.objectContaining({ name: 'email-composer' })] })
      );
    });

    it('does not call a tool without an authenticated session', async () => {
      queueRun();
      getSession.mockResolvedValue({ data: { session: null } });
      aiRespond.mockResolvedValue(aiText('No tools', [toolCall]));
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await agentFramework.executeAgent(request);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not execute unknown tools', async () => {
      queueRun();
      aiRespond.mockResolvedValue(aiText('?', [{ callId: 'c', name: 'rm-rf', arguments: {} }]));
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await agentFramework.executeAgent(request);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('failures', () => {
    it('rejects when the agent does not exist and never calls the AI', async () => {
      queue('agent_metadata', queryBuilder({ data: null, error: { message: 'no rows' } }));

      await expect(agentFramework.executeAgent(request)).rejects.toThrow('Agent ai-sdr-agent not found');
      expect(aiRespond).not.toHaveBeenCalled();
    });

    it('rejects when the run cannot be saved', async () => {
      queue('agent_metadata', queryBuilder({ data: agentRow, error: null }));
      queue('contacts', queryBuilder({ data: contactRow, error: null }));
      queue('agent_runs', queryBuilder({ data: [], error: null }));
      queue('agent_runs', queryBuilder({ data: null, error: { message: 'RLS violation' } }));

      await expect(agentFramework.executeAgent(request)).rejects.toThrow('Failed to save agent run: RLS violation');
      expect(aiRespond).not.toHaveBeenCalled();
    });

    it.each([
      ['rate limit', 'Daily AI quota exceeded'],
      ['server error', 'OpenAI request failed (500)'],
      ['auth', 'Please sign in to use AI features.'],
    ])('marks the run failed and rethrows the real error on an AI %s', async (_label, message) => {
      const { updateRun } = queueRun();
      aiRespond.mockRejectedValue(new Error(message));

      await expect(agentFramework.executeAgent(request)).rejects.toThrow(message);

      expect(updateRun.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', error_message: message }));
    });

    it('still gathers context when the contact lookup yields nothing', async () => {
      queueRun({ contact: { data: null, error: { message: 'not found' } } });
      aiRespond.mockResolvedValue(aiText('ok'));

      const result = await agentFramework.executeAgent(request);

      expect(result.run.status).toBe('completed');
      expect(aiRespond.mock.calls[0][0].instructions).not.toContain('Contact Context');
    });

    it('captures a network failure inside a tool without failing the run', async () => {
      const { updateRun } = queueRun();
      aiRespond.mockResolvedValue(aiText('x', [{ callId: 'c', name: 'email-composer', arguments: { ok: true } }]));
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

      const result = await agentFramework.executeAgent(request);

      // a network failure inside a tool is captured per tool call, the run itself completes
      expect(result.run.status).toBe('completed');
      expect(updateRun.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
    });
  });
});

describe('agentService', () => {
  it('maps agent_metadata rows to agent configs', async () => {
    queue('agent_metadata', queryBuilder({ data: [agentRow, { ...agentRow, id: 'ai-ae-agent', name: 'AI AE Agent', recommended_ui_placement: 'pipeline-buttons' }], error: null }));

    const agents = await agentService.loadAllAgents();

    expect(agents.map((a) => a.name)).toEqual(['AI SDR Agent', 'AI AE Agent']);
    expect(agents[0]).toMatchObject({ id: 'ai-sdr-agent', tools: ['email-composer'], recommended_ui_placement: 'contact-toolbar' });
    expect(agents.filter((a) => a.recommended_ui_placement === 'pipeline-buttons')).toHaveLength(1);
  });

  it('returns an empty list (and logs) when loading agents fails', async () => {
    queue('agent_metadata', queryBuilder({ data: null, error: { message: 'permission denied' } }));
    expect(await agentService.loadAllAgents()).toEqual([]);
    expect(console.error).toHaveBeenCalled();
  });

  it('loads one agent by id and by name, and returns null when missing', async () => {
    queue('agent_metadata', queryBuilder({ data: agentRow, error: null }));
    expect(await agentService.loadAgentMetadata('ai-sdr-agent')).toMatchObject({ id: 'ai-sdr-agent', name: 'AI SDR Agent' });

    queue('agent_metadata', queryBuilder({ data: agentRow, error: null }));
    expect(await agentService.loadAgentByName('AI SDR Agent')).toMatchObject({ id: 'ai-sdr-agent' });

    queue('agent_metadata', queryBuilder({ data: null, error: { message: 'no rows' } }));
    expect(await agentService.loadAgentMetadata('missing')).toBeNull();
  });

  it('saves an agent run and returns the stored row', async () => {
    const insert = queryBuilder({ data: savedRun, error: null });
    queue('agent_runs', insert);

    const run = await agentService.saveAgentRun({ agent_id: 'ai-sdr-agent', user_id: 'user-1', input_data: {}, status: 'running' } as any);

    expect(run).toEqual(savedRun);
    expect(insert.insert).toHaveBeenCalledWith(expect.objectContaining({ agent_id: 'ai-sdr-agent', status: 'running' }));
  });

  it('returns null when a run cannot be saved and false when it cannot be updated', async () => {
    queue('agent_runs', queryBuilder({ data: null, error: { message: 'insert failed' } }));
    expect(await agentService.saveAgentRun({ agent_id: 'a', user_id: 'u', input_data: {}, status: 'running' } as any)).toBeNull();

    queue('agent_runs', queryBuilder({ error: { message: 'update failed' } }));
    expect(await agentService.updateAgentRun('run-1', { status: 'failed' })).toBe(false);
  });

  it('updates a run by id', async () => {
    const update = queryBuilder({ error: null });
    queue('agent_runs', update);

    expect(await agentService.updateAgentRun('run-1', { status: 'completed' })).toBe(true);
    expect(update.eq).toHaveBeenCalledWith('id', 'run-1');
  });

  it('filters run history by agent, contact and deal', async () => {
    const q = queryBuilder({ data: [savedRun], error: null });
    queue('agent_runs', q);

    const runs = await agentService.loadAgentRuns('ai-sdr-agent', 'contact-1', 'deal-1', 5);

    expect(runs).toEqual([savedRun]);
    expect(q.limit).toHaveBeenCalledWith(5);
    expect(q.eq).toHaveBeenCalledWith('agent_id', 'ai-sdr-agent');
    expect(q.eq).toHaveBeenCalledWith('contact_id', 'contact-1');
    expect(q.eq).toHaveBeenCalledWith('deal_id', 'deal-1');
  });

  it('returns no runs when the history query fails', async () => {
    queue('agent_runs', queryBuilder({ data: null, error: { message: 'timeout' } }));
    expect(await agentService.loadAgentRuns()).toEqual([]);
  });
});
