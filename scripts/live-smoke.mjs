// Live smoke test: real browser + real backend, as a throwaway signed-in user.
//
//   SB_ANON=<project anon key> SHOTS=<screenshot dir> SMOKE_EMAIL=<user> SMOKE_PASSWORD=<pw> node scripts/live-smoke.mjs
//   (without SMOKE_EMAIL it tries the public signup endpoint, which fails on the shared project: see the audit doc)
//
// WRITES to the project it points at: it creates one auth user through the public signup endpoint, one contact,
// one activity and one analytics row. Delete the printed USER_ID afterwards (all rows cascade):
//   delete from auth.users where id = '<USER_ID>';
// Needs: a confirmed email/password user, and the test site (SITE) deployed against the same project.
// Real browser + real backend smoke test of the deployed test site, as a throwaway signed-in user.
// Creates one auth user through the public signup endpoint, drives the app, prints findings.
// The caller deletes the user afterwards (see cleanup SQL) -- this script never touches other users' data.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SITE = 'https://contactsfeature-byok-test.netlify.app';
const SB = 'https://bzxohkrxcwodllketcpz.supabase.co';
const ANON = process.env.SB_ANON;
const REF = 'bzxohkrxcwodllketcpz';

const rand = crypto.randomBytes(5).toString('hex');
const EMAIL = `cf-smoke-${rand}@example.com`;
const PASSWORD = crypto.randomBytes(12).toString('base64url') + 'aA1!';

const log = (k, v) => console.log(`${k.padEnd(34)} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function rest(path, token, init = {}) {
  const res = await fetch(`${SB}${path}`, {
    ...init,
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(init.headers || {}) },
  });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

(async () => {
  // 1. sign in (SMOKE_EMAIL / SMOKE_PASSWORD) or, if not given, sign up through the public endpoint
  const useGiven = process.env.SMOKE_EMAIL && process.env.SMOKE_PASSWORD;
  const su = useGiven
    ? await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD }) })
    : await fetch(`${SB}/auth/v1/signup`, { method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  const session = await su.json();
  log(useGiven ? 'sign-in status' : 'signup status', su.status);
  if (!session.access_token) { log('auth failed', JSON.stringify(session).slice(0, 200)); process.exit(2); }
  const uid = session.user.id;
  log('test user id', uid);
  const token = session.access_token;

  // 2. RLS through PostgREST as that user: insert own contact, cannot insert as someone else
  const own = await rest('/rest/v1/cf_contacts', token, { method: 'POST', body: JSON.stringify({ user_id: uid, name: 'Smoke Test One', first_name: 'Smoke', last_name: 'One', email: `one-${rand}@example.com`, company: 'Smoke Co', title: 'VP Testing', status: 'lead' }) });
  log('insert own contact', own.status);
  const forged = await rest('/rest/v1/cf_contacts', token, { method: 'POST', body: JSON.stringify({ user_id: '00000000-0000-4000-8000-000000000000', name: 'Forged' }) });
  log('insert as another user (expect 4xx)', forged.status);
  const cid = Array.isArray(own.body) ? own.body[0]?.id : undefined;
  log('own contact id', cid || JSON.stringify(own.body).slice(0, 200));
  const act = await rest('/rest/v1/cf_contact_activities', token, { method: 'POST', body: JSON.stringify({ contact_id: cid, activity_type: 'note', description: 'smoke' }) });
  log('insert cf_contact_activities', act.status);
  const ana = await rest('/rest/v1/ai_tool_analytics', token, { method: 'POST', body: JSON.stringify({ tool_name: 'smoke', action: 'run', success: true }) });
  log('insert ai_tool_analytics', ana.status);
  const otherApp = await rest('/rest/v1/contact_activities?select=id&limit=1', token);
  log('other app table contact_activities', `${otherApp.status} rows=${Array.isArray(otherApp.body) ? otherApp.body.length : '?'}`);

  // 3. the deployed functions, called directly with the user's JWT and no key saved
  const call = async (fn, body) => {
    const r = await fetch(`${SITE}/.netlify/functions/${fn}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const t = await r.text();
    return `${r.status} ${t.slice(0, 160)}`;
  };
  log('ai-key status (no key yet)', await call('ai-key', { action: 'status' }));
  log('ai-key save invalid key', await call('ai-key', { action: 'save', apiKey: 'sk-invalid-smoke-test-key-000000000000' }));
  log('openai-contact-analysis, no key', await call('openai-contact-analysis', { contactId: cid }));
  log('follow-up-sdr, no key', await call('follow-up-sdr', { contactId: cid }));
  log('email-key status', await call('email-key', { action: 'status' }));
  log('send-contact-email, no email key', await call('send-contact-email', { contactId: cid }));
  log('no auth header', await (async () => { const r = await fetch(`${SITE}/.netlify/functions/ai-proxy`, { method: 'POST', body: '{}' }); return `${r.status}`; })());

  // 4. browser, real session
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const exp = Math.floor(Date.now() / 1000) + (session.expires_in || 3600);
  await ctx.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `sb-${REF}-auth-token`,
    JSON.stringify({ access_token: token, refresh_token: session.refresh_token, expires_in: session.expires_in, expires_at: exp, token_type: 'bearer', user: session.user }),
  ]);
  const page = await ctx.newPage();
  const fnCalls = [];
  const restCalls = [];
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 160)));
  page.on('response', async (r) => {
    const u = r.url();
    if (u.includes('/.netlify/functions/')) fnCalls.push(`${r.request().method()} ${u.split('/functions/')[1].split('?')[0]} -> ${r.status()}`);
    else if (u.includes('/rest/v1/')) restCalls.push(`${r.request().method()} ${u.split('/rest/v1/')[1].split('?')[0]} -> ${r.status()}`);
  });

  await page.goto(SITE, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(2500);
  const skip = page.getByRole('button', { name: /skip welcome experience/i });
  if (await skip.isVisible({ timeout: 4000 }).catch(() => false)) await skip.click();

  const listed = await page.getByText(/Smoke/).first().isVisible({ timeout: 25000 }).catch(() => false);
  log('UI lists the user\'s contact from DB', listed);
  log('UI shows demo-contacts banner', await page.getByText(/viewing demo contacts/i).isVisible().catch(() => false));
  await page.screenshot({ path: process.env.SHOTS + '/list.png' });

  if (listed) {
    // Score on a card with no key saved: must call the server and show the key prompt, never invent a score.
    const before = fnCalls.length;
    await page.getByRole('button', { name: 'Score', exact: true }).first().click();
    await page.waitForTimeout(6000);
    const afterScore = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    log('Score clicked -> function calls', fnCalls.slice(before));
    log('Score shows key prompt/error', /openai api key|add your openai|settings/i.test(afterScore));
    log('Score left a fake number', /score:?\s*\d{2,3}\b/i.test(afterScore) && !/very high|weak/i.test(afterScore));
    await page.screenshot({ path: process.env.SHOTS + '/after-score.png' });

    await page.getByRole('button', { name: 'View', exact: true }).first().click();
    await page.waitForTimeout(3500);
    const detailText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    log('detail view opened', /overview|activity|journey|email|ai insights/i.test(detailText) && /Smoke/.test(detailText));
    log('detail tabs seen', ['Overview', 'Email', 'Journey', 'Insights', 'Research', 'Strategy', 'Analytics'].filter((t) => new RegExp(t, 'i').test(detailText)));
    await page.screenshot({ path: process.env.SHOTS + '/detail.png' });
    log('UI shows fake/mock marker', /mock|lorem|sample data generated/i.test(detailText));
  }

  log('netlify function calls', fnCalls.slice(0, 20));
  log('supabase REST calls', restCalls.slice(0, 20));
  log('page errors', pageErrors.slice(0, 6));
  await browser.close();
  console.log('\nUSER_ID=' + uid);
})().catch((e) => { console.error('SMOKE ERROR', e); process.exit(1); });
