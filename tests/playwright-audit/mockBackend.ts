import type { Page, Request, Route } from '@playwright/test';

/**
 * Network mocks for the contacts browser audit.
 * Nothing here talks to OpenAI or a real Supabase project: every request the
 * app makes is intercepted and answered with canned JSON, and recorded so the
 * spec can assert that AI calls are authenticated and well-formed.
 */

export const TOKEN = 'test-access-token';
export const STORAGE_KEY = 'sb-localhost-auth-token';

export interface RecordedCall {
  url: string;
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export const contactRows = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: 'user-1',
    name: 'Ada Lovelace',
    first_name: 'Ada',
    last_name: 'Lovelace',
    email: 'ada@analytical.example',
    phone: '+15551230001',
    title: 'CTO',
    company: 'Analytical Engines',
    industry: 'Software',
    status: 'lead',
    interest_level: 'hot',
    ai_score: null,
    sources: ['Manual'],
    tags: ['vip'],
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z'
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    user_id: 'user-1',
    name: 'Grace Hopper',
    first_name: 'Grace',
    last_name: 'Hopper',
    email: 'grace@cobol.example',
    phone: '+15551230002',
    title: 'Rear Admiral',
    company: 'Compilers Inc',
    industry: 'Defense',
    status: 'prospect',
    interest_level: 'medium',
    ai_score: 40,
    sources: ['Referral'],
    tags: [],
    notes: '',
    created_at: '2026-01-03T00:00:00Z',
    updated_at: '2026-01-04T00:00:00Z'
  }
];

export function responsesPayload(text: string) {
  return {
    id: 'resp_test',
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
    ]
  };
}

export const SCORE_JSON = JSON.stringify({
  overall: 82,
  score: 82,
  breakdown: { fitScore: 80, engagementScore: 70, conversionProbability: 60, urgencyScore: 50 },
  reasoning: ['Senior decision maker'],
  recommendations: ['Book a demo'],
  nextBestActions: ['Send intro email'],
  confidence: 90
});

export const ENRICH_JSON = JSON.stringify({
  name: 'Ada Lovelace', title: 'CTO', company: 'Analytical Engines', industry: 'Software', confidence: 80
});

export interface MockOptions {
  /** Make every AI endpoint fail with HTTP 500 */
  failAi?: boolean;
  /** BYOK: does the signed-in user already have an OpenAI key saved? (default true) */
  hasKey?: boolean;
  /** BYOK email: has the signed-in user connected their own Resend/SendGrid account? (default true) */
  hasEmail?: boolean;
}

/** Functions that never need the user's OpenAI key. */
const NON_AI_FUNCTIONS = new Set(['ai-key', 'email-key', 'send-contact-email', 'crm-integration', 'update-autopilot-settings']);

export async function installMocks(page: Page, options: MockOptions = {}) {
  const calls: RecordedCall[] = [];
  const pageErrors: string[] = [];
  const key = { has: options.hasKey ?? true, last4: options.hasKey === false ? null : 'wxyz', model: 'gpt-5.2' };
  const keyStatus = () => ({
    hasKey: key.has, last4: key.has ? key.last4 : null, validatedAt: key.has ? '2026-01-01T00:00:00Z' : null,
    model: key.model, models: ['gpt-5.2', 'gpt-5.2-thinking', 'gpt-5.2-instant', 'gpt-5.2-pro'],
  });
  const email = { connected: options.hasEmail ?? true, provider: 'resend', fromEmail: 'me@mydomain.example', fromName: 'Me', last4: 'wxyz' };
  const emailStatus = () => ({
    connected: email.connected,
    provider: email.connected ? email.provider : null,
    fromEmail: email.connected ? email.fromEmail : null,
    fromName: email.connected ? email.fromName : null,
    last4: email.connected ? email.last4 : null,
    validatedAt: email.connected ? '2026-01-01T00:00:00Z' : null,
    providers: ['resend', 'sendgrid'],
  });
  const noKey = (route: Route) => json(route, { error: 'Add your OpenAI API key in Settings to use AI features', code: 'ai_key_required' }, 428);
  page.on('pageerror', e => pageErrors.push(e.message));

  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  await page.addInitScript(
    ([key, token, exp]) => {
      localStorage.setItem(
        key as string,
        JSON.stringify({
          access_token: token,
          refresh_token: 'test-refresh',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: exp,
          user: {
            id: 'user-1',
            aud: 'authenticated',
            role: 'authenticated',
            email: 'tester@example.com',
            app_metadata: {},
            user_metadata: {},
            created_at: '2026-01-01T00:00:00Z'
          }
        })
      );
      // Skip first-run guidance overlays
      localStorage.setItem('welcome_completed', 'true');
    },
    [STORAGE_KEY, TOKEN, expiresAt] as const
  );

  const record = async (request: Request) => {
    const url = new URL(request.url());
    let body: unknown = undefined;
    try {
      body = request.postDataJSON();
    } catch {
      body = request.postData() ?? undefined;
    }
    calls.push({
      url: request.url(),
      method: request.method(),
      path: url.pathname,
      authorization: request.headers()['authorization'],
      body
    });
  };

  const json = (route: Route, data: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', ...headers },
      body: JSON.stringify(data)
    });

  // Supabase auth
  await page.route('**/auth/v1/**', async route => {
    const url = route.request().url();
    if (url.includes('/user')) {
      return json(route, {
        id: 'user-1', aud: 'authenticated', role: 'authenticated', email: 'tester@example.com',
        app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z'
      });
    }
    return json(route, {});
  });

  // Supabase REST
  await page.route('**/rest/v1/**', async route => {
    const request = route.request();
    await record(request);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/cf_contacts')) {
      if (request.method() === 'GET') {
        return json(route, contactRows, 200, { 'content-range': `0-${contactRows.length - 1}/${contactRows.length}` });
      }
      if (request.method() === 'PATCH') {
        const patch = (request.postDataJSON() ?? {}) as Record<string, unknown>;
        return json(route, [{ ...contactRows[0], ...patch }]);
      }
      if (request.method() === 'DELETE') {
        return json(route, [{ id: contactRows[0]!.id }]);
      }
      if (request.method() === 'POST') {
        const row = (request.postDataJSON() ?? {}) as Record<string, unknown>;
        return json(route, [{ ...contactRows[0], ...row, id: '33333333-3333-4333-8333-333333333333' }], 201);
      }
    }
    return json(route, request.method() === 'GET' ? [] : {}, 200, { 'content-range': '*/0' });
  });

  // Netlify functions (AI backends)
  await page.route('**/.netlify/functions/**', async route => {
    const request = route.request();
    await record(request);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    if (name === 'ai-key') {
      const body = (request.postDataJSON() ?? {}) as { action?: string; apiKey?: string; model?: string };
      if (body.action === 'save') {
        if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(body.apiKey ?? '')) return json(route, { error: 'That does not look like an OpenAI API key' }, 400);
        key.has = true; key.last4 = (body.apiKey ?? '').slice(-4);
        if (body.model) key.model = body.model;
      } else if (body.action === 'remove') {
        key.has = false; key.last4 = null;
      } else if (body.action === 'set_model' && body.model) {
        key.model = body.model;
      }
      return json(route, keyStatus());
    }
    if (name === 'email-key') {
      const body = (request.postDataJSON() ?? {}) as { action?: string; provider?: string; apiKey?: string; fromEmail?: string; fromName?: string };
      if (body.action === 'save') {
        const shape = body.provider === 'sendgrid' ? /^SG\.[A-Za-z0-9_.-]{20,}$/ : /^re_[A-Za-z0-9_-]{16,}$/;
        if (!shape.test(body.apiKey ?? '')) return json(route, { error: 'That does not look like a valid API key' }, 400);
        Object.assign(email, { connected: true, provider: body.provider, fromEmail: body.fromEmail, fromName: body.fromName ?? '', last4: (body.apiKey ?? '').slice(-4) });
      } else if (body.action === 'remove') {
        email.connected = false;
      }
      return json(route, emailStatus());
    }
    if (name === 'send-contact-email') {
      if (!email.connected) return json(route, { error: 'Connect your email in Settings to send email', code: 'email_key_required' }, 428);
      return json(route, { success: true, provider: email.provider, messageId: 'msg-1' });
    }
    if (!key.has && !NON_AI_FUNCTIONS.has(name)) return noKey(route);
    if (options.failAi) return json(route, { error: 'upstream failure' }, 500);
    if (name === 'ai-proxy') {
      const body = (request.postDataJSON() ?? {}) as { api?: string };
      if (body.api === 'chat') {
        return json(route, { choices: [{ message: { role: 'assistant', content: ENRICH_JSON } }] });
      }
      return json(route, responsesPayload(SCORE_JSON));
    }
    return json(route, { success: true, data: {} });
  });

  // Supabase edge functions
  await page.route('**/functions/v1/**', async route => {
    const request = route.request();
    await record(request);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (!key.has) return noKey(route);
    if (options.failAi) return json(route, { error: 'upstream failure' }, 500);
    return json(route, { success: true, data: {} });
  });

  return { calls, pageErrors };
}
