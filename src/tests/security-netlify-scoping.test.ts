import { describe, it, expect, vi, afterEach } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';
import { loadCjs, makeMemDb, supabaseStubs, post, parse, okJson, stubFetch, REPO_ROOT, FUNCTIONS_DIR, U1, U2 } from './security-netlify-helpers';

const responsesOk = (text: string) => okJson({
  id: 'r', status: 'completed', model: 'm',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
});

describe('removed functions', () => {
  it('send-sms (shared Twilio account), agentmail webhook and the agentmail client are gone', () => {
    expect(existsSync(resolve(FUNCTIONS_DIR, 'send-sms.js'))).toBe(false);
    expect(existsSync(resolve(FUNCTIONS_DIR, 'agentmail-webhook-simple.ts'))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, 'lib/agentmailClient.ts'))).toBe(false);
  });

  it('nothing in src calls send-sms', () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? walk(resolve(dir, d.name)) : [resolve(dir, d.name)]);
    const hits = walk(resolve(REPO_ROOT, 'src'))
      .filter((f) => /\.(ts|tsx|js)$/.test(f) && !f.includes('/tests/'))
      .filter((f) => readFileSync(f, 'utf8').includes('send-sms'));
    expect(hits).toEqual([]);
  });
});

describe('deal -> contact ownership scoping', () => {
  afterEach(() => vi.unstubAllGlobals());

  const seed = () => ({
    deals: [{ id: 'deal-1', user_id: U1, contact_id: 'contact-foreign', name: 'Big deal', value: 1000, stage: 'proposal' }],
    // the deal points at a contact owned by ANOTHER user (cross-tenant FK)
    contacts: [{ id: 'contact-foreign', user_id: U2, firstname: 'Victim', company: 'ForeignCorp', title: 'CEO', industry: 'saas', email: 'victim@foreign.test' }],
    agent_logs: [],
  });

  for (const fn of ['deal-analysis-agent', 'negotiation-coach-agent']) {
    it(`${fn} never loads a contact owned by someone else through deal.contact_id`, async () => {
      process.env['OPENAI_API_KEY'] = 'k'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
      process.env['AI_DAILY_QUOTA'] = '100';
      const db = makeMemDb(seed() as any);
      const fetchMock = stubFetch((url) => (url.includes('openai.com')
        ? responsesOk(JSON.stringify({ analysis: 'ok' }))
        : { ok: false, status: 404, json: async () => ({}) }));
      const handler = loadCjs(`${fn}.js`, supabaseStubs(db)).handler;
      await post(handler, U1, { dealId: 'deal-1', contactId: 'contact-foreign' });

      const contactQuery = db.log.find((l) => l.table === 'contacts');
      expect(contactQuery?.filters).toContainEqual(['user_id', 'eq', U1]);
      const prompts = fetchMock.mock.calls.filter((c) => String(c[0]).includes('openai.com')).map((c) => c[1].body).join('\n');
      expect(prompts).not.toContain('ForeignCorp');
      expect(prompts).not.toContain('victim@foreign.test');
    });
  }
});

describe('error responses contain no raw upstream or database text', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('send-contact-email hides database errors behind a correlation id', async () => {
    const db = makeMemDb({ contacts: [] }, { failTables: ['contacts'] });
    const handler = loadCjs('send-contact-email.js', supabaseStubs(db)).handler;
    const res = await post(handler, U1, { contactId: '33333333-3333-4333-8333-333333333333', subject: 's', body: 'b' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toMatch(/broken|secret detail|relation "/);
    expect(parse(res).correlationId).toBeTruthy();
  });

  it('adaptive-playbook (a Responses function) does not echo OpenAI errors', async () => {
    process.env['OPENAI_API_KEY'] = 'k'; process.env['ALLOW_PLATFORM_KEY'] = 'true';
    process.env['AI_DAILY_QUOTA'] = '100';
    const db = makeMemDb({});
    stubFetch(() => ({ ok: false, status: 500, json: async () => ({ error: { message: 'internal: org-SECRET quota detail' } }) }));
    const handler = loadCjs('adaptive-playbook.js', supabaseStubs(db)).handler;
    const db2 = makeMemDb({ contacts: [{ id: '44444444-4444-4444-8444-444444444444', user_id: U1 }] });
    const handler2 = loadCjs('adaptive-playbook.js', supabaseStubs(db2)).handler;
    const res = await post(handler2, U1, { contact: { id: '44444444-4444-4444-8444-444444444444', name: 'A', company: 'Co' }, currentStage: 'prospect', businessGoals: ['grow'], automationType: 'comprehensive', playbookType: 'comprehensive' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('org-SECRET');
    expect(res.body).not.toMatch(/"details"/);
    expect(parse(res).correlationId).toBeTruthy();
    void handler;
  });

  it('the Responses functions refuse an entity that belongs to another user (404) before calling OpenAI', async () => {
    process.env['AI_DAILY_QUOTA'] = '100';
    const db = makeMemDb({ contacts: [{ id: '44444444-4444-4444-8444-444444444444', user_id: U2 }] });
    const fetchMock = stubFetch(() => okJson({}));
    const handler = loadCjs('lead-nurturing.js', supabaseStubs(db)).handler;
    const res = await post(handler, U1, { contact: { id: '44444444-4444-4444-8444-444444444444', name: 'A', company: 'Co' } });
    expect(res.statusCode).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no handler echoes `details: error.message`', () => {
    const offenders = readdirSync(FUNCTIONS_DIR)
      .filter((f) => /\.(js|ts|cjs)$/.test(f))
      .filter((f) => /details:\s*(error|err|e)\.message/.test(readFileSync(resolve(FUNCTIONS_DIR, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('video-call-scheduler validation', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('rejects bad title / duration / startTime before any database or Zoom call', async () => {
    process.env['AI_DAILY_QUOTA'] = '100';
    const db = makeMemDb({ contacts: [] });
    const fetchMock = stubFetch(() => okJson({}));
    const handler = loadCjs('video-call-scheduler.js', supabaseStubs(db)).handler;
    const contactId = '33333333-3333-4333-8333-333333333333';
    expect((await post(handler, U1, { contactId, platform: 'zoom', title: 'x\r\ny', startTime: new Date(Date.now() + 3600e3).toISOString() })).statusCode).toBe(400);
    expect((await post(handler, U1, { contactId, duration: 100000 })).statusCode).toBe(400);
    expect((await post(handler, U1, { contactId, startTime: 'not a date' })).statusCode).toBe(400);
    expect((await post(handler, U1, { contactId, startTime: '2001-01-01T00:00:00Z' })).statusCode).toBe(400);
    expect((await post(handler, U1, { contactId, platform: 'teams' })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.log.length).toBe(0);
  });
});

describe('manage-sdr-thread daysOld clamp', () => {
  it('rejects out of range values', async () => {
    process.env['AI_DAILY_QUOTA'] = '100';
    const db = makeMemDb({ contacts: [] });
    const handler = loadCjs('manage-sdr-thread.js', supabaseStubs(db)).handler;
    for (const daysOld of [0, -5, 366, 1.5, '30']) {
      expect((await post(handler, U1, { action: 'cleanup', daysOld })).statusCode).toBe(400);
    }
    expect((await post(handler, U1, { action: 'cleanup', daysOld: 30 })).statusCode).toBe(200);
  });
});

describe('CORS', () => {
  it('honours FUNCTION_ALLOW_ORIGINS and adds CORS headers to early returns', async () => {
    process.env['FUNCTION_ALLOW_ORIGINS'] = 'https://app.example.com';
    const db = makeMemDb({});
    const handler = loadCjs('ai-respond.js', supabaseStubs(db)).handler;
    const res = await handler({ httpMethod: 'POST', headers: { origin: 'https://app.example.com' }, body: '{}' }); // 401 early return
    expect(res.statusCode).toBe(401);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://app.example.com');
    const other = await handler({ httpMethod: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' });
    expect(other.headers['Access-Control-Allow-Origin']).toBe('https://app.example.com');
    delete process.env['FUNCTION_ALLOW_ORIGINS'];
    const open = await handler({ httpMethod: 'OPTIONS', headers: {}, body: '' });
    expect(open.headers['Access-Control-Allow-Origin']).toBe('*');
  });
});
