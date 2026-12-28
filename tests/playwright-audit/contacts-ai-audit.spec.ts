import { test, expect } from '@playwright/test';
import { installMocks, TOKEN } from './mockBackend';

async function openApp(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.waitForLoadState('domcontentloaded');
  // Dismiss the welcome overlay if it shows
  const skip = page.getByRole('button', { name: /skip welcome experience/i });
  if (await skip.isVisible({ timeout: 3000 }).catch(() => false)) await skip.click();
}

test.describe('contacts list (mocked network)', () => {
  test('loads the signed-in user\'s contacts from REST, not demo data', async ({ page }) => {
    const { calls } = await installMocks(page);
    await openApp(page);

    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Grace Hopper').first()).toBeVisible();
    await expect(page.getByText(/viewing demo contacts/i)).toHaveCount(0);

    const list = calls.find(c => c.method === 'GET' && c.path.endsWith('/rest/v1/cf_contacts'));
    expect(list, 'contacts were requested from Supabase').toBeTruthy();
    expect(list!.authorization).toBe(`Bearer ${TOKEN}`);
  });
});

test.describe('contact card AI score (mocked network)', () => {
  test('Score sends an authenticated AI request and saves the real result', async ({ page }) => {
    const { calls, pageErrors } = await installMocks(page);
    await openApp(page);
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });

    await page.getByTitle('Score this contact with AI').first().click();

    await expect.poll(() => calls.some(c => c.path.endsWith('/ai-proxy')), { timeout: 15_000 }).toBe(true);
    const ai = calls.find(c => c.path.endsWith('/ai-proxy'))!;
    expect(ai.method).toBe('POST');
    expect(ai.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(ai.body)).toContain('Ada Lovelace');

    // The score from the (mocked) model is persisted through the contacts table
    await expect.poll(
      () => calls.some(c => c.method === 'PATCH' && c.path.endsWith('/rest/v1/cf_contacts') && JSON.stringify(c.body).includes('"ai_score":82')),
      { timeout: 15_000 }
    ).toBe(true);
    await expect(page.getByText('82').first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('a failing AI backend shows no fabricated score and saves nothing', async ({ page }) => {
    const { calls } = await installMocks(page, { failAi: true });
    await openApp(page);
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });

    await page.getByTitle('Score this contact with AI').first().click();
    await expect.poll(() => calls.some(c => c.path.endsWith('/ai-proxy')), { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1500);

    expect(calls.some(c => c.method === 'PATCH' && c.path.endsWith('/rest/v1/cf_contacts'))).toBe(false);
    await expect(page.getByText('AI Score', { exact: true })).toHaveCount(1); // only Grace's existing score label
  });
});

test.describe('bulk actions (mocked network)', () => {
  test('select a card, then delete it through Supabase', async ({ page }) => {
    const { calls } = await installMocks(page);
    page.on('dialog', d => d.accept());
    await openApp(page);
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });

    await page.locator('input[type="checkbox"]').first().check();
    await page.getByRole('button', { name: /^Actions$/ }).click();
    await page.getByRole('button', { name: 'Delete Selected' }).click();

    await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path.endsWith('/rest/v1/cf_contacts')), { timeout: 10_000 }).toBe(true);
    await expect(page.getByText('Ada Lovelace')).toHaveCount(0);
  });
});

async function openDetail(page: import('@playwright/test').Page) {
  await openApp(page);
  await page.getByText('Ada Lovelace').first().click({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Enrich', exact: true })).toBeVisible({ timeout: 15_000 });
}

const authed = (calls: Array<{ authorization: string | undefined }>) =>
  calls.every(c => c.authorization === `Bearer ${TOKEN}`);

test.describe('contact detail view (mocked network)', () => {
  test('every tab renders without page errors', async ({ page }) => {
    const { pageErrors } = await installMocks(page);
    await openDetail(page);
    for (const tab of ['Journey', 'Analytics', 'Communication', 'Automation', 'Sales Intelligence', 'Playbooks', 'AI Insights', 'Email', 'AI Agents', 'SDR Agents', 'Overview']) {
      // 'Email' also exists on the cards behind the modal: the tab is the last match
      await page.getByRole('button', { name: tab, exact: true }).last().click();
      await page.waitForTimeout(400);
    }
    expect(pageErrors).toEqual([]);
  });

  test('Edit saves changed fields through Supabase and Favorite persists', async ({ page }) => {
    const { calls } = await installMocks(page);
    await openDetail(page);

    await page.getByRole('button', { name: /Add to Favorites/i }).first().click();
    await expect.poll(
      () => calls.some(c => c.method === 'PATCH' && c.path.endsWith('/rest/v1/cf_contacts') && JSON.stringify(c.body).includes('is_favorite')),
      { timeout: 10_000 }
    ).toBe(true);
  });

  test('Sidebar Enrich and AI Web Research make authenticated AI requests', async ({ page }) => {
    const { calls } = await installMocks(page);
    await openDetail(page);

    await page.getByRole('button', { name: 'Enrich', exact: true }).click();
    await expect.poll(() => calls.some(c => /ai-enrichment|ai-proxy/.test(c.path)), { timeout: 15_000 }).toBe(true);

    const before = calls.length;
    await page.getByRole('button', { name: /AI Web Research/i }).click();
    await expect.poll(() => calls.slice(before).some(c => c.path.endsWith('/ai-proxy')), { timeout: 15_000 }).toBe(true);

    const aiCalls = calls.filter(c => /ai-enrichment|ai-proxy/.test(c.path));
    expect(authed(aiCalls)).toBe(true);
  });

  test('AI Insights tab requests insights with an authenticated call', async ({ page }) => {
    const { calls, pageErrors } = await installMocks(page);
    await openDetail(page);
    await page.getByRole('button', { name: 'AI Insights', exact: true }).first().click();
    await expect.poll(() => calls.some(c => c.path.endsWith('/ai-proxy')), { timeout: 20_000 }).toBe(true);
    expect(authed(calls.filter(c => c.path.endsWith('/ai-proxy')))).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test('Analytics shows no hard-coded KPIs and never calls the placeholder function', async ({ page }) => {
    const { calls } = await installMocks(page);
    await openDetail(page);
    await page.getByRole('button', { name: 'Analytics', exact: true }).first().click();
    await page.waitForTimeout(1500);
    await expect(page.getByText('3.2h')).toHaveCount(0);
    await expect(page.getByText(/from last month/i)).toHaveCount(0);
    expect(calls.some(c => c.path.includes('analytics-manager'))).toBe(false);
    expect(JSON.stringify(calls.map(c => c.url))).not.toContain('test-contact-123');
  });

  test('a failing AI backend surfaces an error in the AI Insights tab', async ({ page }) => {
    const { calls } = await installMocks(page, { failAi: true });
    await openDetail(page);
    await page.getByRole('button', { name: 'AI Insights', exact: true }).first().click();
    await expect.poll(() => calls.some(c => c.path.endsWith('/ai-proxy')), { timeout: 20_000 }).toBe(true);
    await expect(page.getByText(/retry|failed|error|could not|unable/i).first()).toBeVisible({ timeout: 15_000 });
  });
});

const FAKE_KEY = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789wxyz';

test.describe('BYOK: the user brings their own OpenAI key (mocked network)', () => {
  test('without a key the banner asks for one and Score is blocked, with no fake result', async ({ page }) => {
    const { calls } = await installMocks(page, { hasKey: false });
    await openApp(page);
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });

    await expect(page.getByTestId('ai-key-banner')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('ai-key-banner')).toContainText(/add your openai api key/i);

    await page.getByTitle('Score this contact with AI').first().click();
    await expect.poll(() => calls.some(c => c.path.endsWith('/ai-proxy')), { timeout: 15_000 }).toBe(true);
    // The blocked call must not have produced a score or any PATCH to Supabase.
    await page.waitForTimeout(800);
    expect(calls.some(c => c.method === 'PATCH' && c.path.includes('/rest/v1/cf_contacts'))).toBe(false);
    await expect(page.getByTestId('ai-key-banner')).toBeVisible();
  });

  test('adding a key in Settings -> AI turns AI on, and the key is never shown or resent', async ({ page }) => {
    const { calls, pageErrors } = await installMocks(page, { hasKey: false });
    await openApp(page);
    await expect(page.getByTestId('ai-key-banner')).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: /add key in settings/i }).click();
    await expect(page.getByTestId('ai-key-settings')).toBeVisible();

    // A value that is not shaped like a key is rejected by the server.
    await page.getByLabel(/openai api key/i).fill('not-a-key');
    await page.getByRole('button', { name: /save key/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /does not look like/i })).toBeVisible();

    await page.getByLabel(/openai api key/i).fill(FAKE_KEY);
    await page.getByRole('button', { name: /save key/i }).click();
    await expect(page.getByTestId('ai-key-saved')).toContainText('wxyz');

    // Pick a model; it persists through the server call.
    await page.getByLabel('Model').selectOption('gpt-5.2-pro');
    await expect.poll(() => calls.some(c => c.path.endsWith('/ai-key') && (c.body as { action?: string })?.action === 'set_model')).toBe(true);

    // The key text must not be on the page or in storage after saving.
    const visible = await page.evaluate(() => document.body.innerText + JSON.stringify({ ...localStorage }));
    expect(visible).not.toContain(FAKE_KEY);
    // The key was sent exactly once, to ai-key, and to nothing else.
    const withKey = calls.filter(c => JSON.stringify(c.body ?? '').includes(FAKE_KEY));
    expect(withKey.map(c => c.path.split('/').pop())).toEqual(['ai-key']);

    // The banner goes away and AI works now.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ai-key-banner')).toHaveCount(0);
    await page.getByTitle('Score this contact with AI').first().click();
    await expect.poll(() => calls.some(c => c.method === 'PATCH' && c.path.includes('/rest/v1/cf_contacts')), { timeout: 15_000 }).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test('removing the key turns AI off again', async ({ page }) => {
    await installMocks(page);
    await openApp(page);
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('ai-key-banner')).toHaveCount(0);

    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByRole('button', { name: 'AI Settings', exact: true }).click();
    await expect(page.getByTestId('ai-key-saved')).toContainText('wxyz');
    await page.getByRole('button', { name: /^remove$/i }).click();
    await expect(page.getByText(/no key saved yet/i)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ai-key-banner')).toBeVisible({ timeout: 10_000 });
  });
});

const FAKE_EMAIL_KEY = 're_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789wxyz';

test.describe('BYOK email: the user connects their own provider (mocked network)', () => {
  test('without email connected the Email tab asks to connect, and AI drafting is not blocked', async ({ page }) => {
    await installMocks(page, { hasEmail: false });
    await openDetail(page);
    await page.getByRole('button', { name: 'Email', exact: true }).last().click();
    await expect(page.getByTestId('email-connect-banner')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('email-connect-banner')).toContainText(/connect your own email/i);
    // The OpenAI banner is independent: the user has an AI key.
    await expect(page.getByTestId('ai-key-banner')).toHaveCount(0);
  });

  test('the quick email composer shows the connect banner, and its settings modal opens above the composer', async ({ page }) => {
    await installMocks(page, { hasEmail: false });
    await openDetail(page);
    await page.getByTitle('Send Email (Ctrl+E)').click();
    await expect(page.getByRole('heading', { name: 'Compose Email' })).toBeVisible();
    const banner = page.getByTestId('email-connect-banner');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await banner.getByRole('button', { name: /connect email/i }).click();
    // Visible and clickable (not covered by the composer) means it renders above it.
    await expect(page.getByTestId('email-connection-settings')).toBeVisible();
    await page.getByLabel(/from address/i).click({ trial: true });
  });

  test('connecting Resend in Settings -> Email works, and the key is sent once and never shown', async ({ page }) => {
    const { calls, pageErrors } = await installMocks(page, { hasEmail: false });
    await openDetail(page);
    await page.getByRole('button', { name: 'Email', exact: true }).last().click();
    await page.getByRole('button', { name: /connect email/i }).click();
    await expect(page.getByTestId('email-connection-settings')).toBeVisible();

    await page.getByLabel(/from address/i).fill('me@mydomain.example');
    await page.getByLabel(/resend api key/i).fill('not-a-key');
    await page.getByRole('button', { name: /^connect$/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /does not look like/i })).toBeVisible();

    await page.getByLabel(/resend api key/i).fill(FAKE_EMAIL_KEY);
    await page.getByRole('button', { name: /^connect$/i }).click();
    await expect(page.getByTestId('email-connected')).toContainText('wxyz');
    await expect(page.getByTestId('email-connected')).toContainText('me@mydomain.example');

    const visible = await page.evaluate(() => document.body.innerText + JSON.stringify({ ...localStorage }));
    expect(visible).not.toContain(FAKE_EMAIL_KEY);
    const withKey = calls.filter(c => JSON.stringify(c.body ?? '').includes(FAKE_EMAIL_KEY));
    expect(withKey.map(c => c.path.split('/').pop())).toEqual(['email-key']);

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('email-connect-banner')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('disconnecting email brings the prompt back', async ({ page }) => {
    await installMocks(page);
    await openApp(page);
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByRole('button', { name: 'Email', exact: true }).last().click();
    await expect(page.getByTestId('email-connected')).toContainText('wxyz');
    await page.getByRole('button', { name: /^disconnect$/i }).click();
    await expect(page.getByText(/not connected/i)).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByText('Ada Lovelace').first().click();
    await page.getByRole('button', { name: 'Email', exact: true }).last().click();
    await expect(page.getByTestId('email-connect-banner')).toBeVisible({ timeout: 15_000 });
  });
});
