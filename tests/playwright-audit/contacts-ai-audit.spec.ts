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

    const list = calls.find(c => c.method === 'GET' && c.path.endsWith('/rest/v1/contacts'));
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
      () => calls.some(c => c.method === 'PATCH' && c.path.endsWith('/rest/v1/contacts') && JSON.stringify(c.body).includes('"ai_score":82')),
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

    expect(calls.some(c => c.method === 'PATCH' && c.path.endsWith('/rest/v1/contacts'))).toBe(false);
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

    await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path.endsWith('/rest/v1/contacts')), { timeout: 10_000 }).toBe(true);
    await expect(page.getByText('Ada Lovelace')).toHaveCount(0);
  });
});
