import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

/**
 * The accounts surface is a MODAL on the Auto Poster now — the standalone
 * `/accounts` route was deleted in the Auto Poster redesign (D5/D6). It is
 * reached by `?accounts=1`, which is also the OAuth return target, so these
 * specs exercise exactly the URL every provider callback redirects to.
 */
const ACCOUNTS_URL = '/posts/create?accounts=1';

/**
 * Pick a platform and clear the warm-up warning, returning the OAuth popup.
 *
 * TWO product changes broke the old version of these tests, and both are
 * deliberate:
 *   1. EVERY connect now goes through a warm-up warning modal first
 *      (`lib/hooks/useConnectWithWarning.ts` — "Fires every time, from every
 *      button — there is no path to OAuth that skips the warning").
 *   2. OAuth opens in a POPUP, not the current tab
 *      (`launchOAuthWithPopupFallback`), so waiting for a `response` on the
 *      main page waits forever.
 */
async function startOAuth(page: import('@playwright/test').Page, platform: string) {
  await openConnectMenu(page);
  await page.getByRole('menuitem', { name: platform }).click();

  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'I understand, continue' }).click(),
  ]);
  return popup;
}

/** Open the modal's one "Connect account" dropdown. */
async function openConnectMenu(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Connect account', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible({ timeout: 5_000 });
}

test.describe('Connected Accounts', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('the accounts modal opens from ?accounts=1 with Connect buttons visible', async ({ page }) => {
    await navigateTo(page, ACCOUNTS_URL);

    // The modal SUPPRESSES the component's own `<h1>Connected Accounts</h1>`
    // (AccountsContent.tsx:220) and titles itself "Your accounts".
    await expect(
      page.getByRole('heading', { name: 'Your accounts' }),
    ).toBeVisible({ timeout: 10_000 });

    // Per-platform "Connect Instagram" / "Connect TikTok" buttons are gone —
    // one "Connect account" dropdown lists every platform
    // (AccountsContent.tsx:1043).
    await openConnectMenu(page);
    await expect(page.getByRole('menuitem', { name: 'Instagram' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'TikTok' })).toBeVisible();
  });

  test('clicking Connect Instagram opens the Instagram OAuth flow', async ({ page }) => {
    await navigateTo(page, ACCOUNTS_URL);

    // Listen for navigation to the OAuth endpoint
    const popup = await startOAuth(page, 'Instagram');
    expect(popup.url()).toContain('/api/oauth/instagram');
  });

  test('clicking Connect TikTok opens the TikTok OAuth flow', async ({ page }) => {
    await navigateTo(page, ACCOUNTS_URL);

    const popup = await startOAuth(page, 'TikTok');
    expect(popup.url()).toContain('/api/oauth/tiktok');
  });
});
