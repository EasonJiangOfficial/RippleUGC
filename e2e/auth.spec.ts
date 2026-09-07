import { test, expect } from '@playwright/test';
import {
  login,
  register,
  uniqueEmail,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  TEST_USER_NAME,
  navigateTo,
} from './helpers';

test.describe('Authentication', () => {
  // This whole file exercises the signed-OUT paths, so it must not inherit the
  // suite-wide storage state from the `setup` project.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('register new account — lands on verify step', async ({ page }) => {
    const email = uniqueEmail();
    await register(page, email, TEST_USER_PASSWORD, TEST_USER_NAME);

    // After registration the page transitions to the "Verify Email" step
    await expect(page.getByText('Verify Email')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByPlaceholder('000000')).toBeVisible();
  });

  test('register with already-taken email bridges to sign-in WITHOUT confirming the account', async ({
    page,
  }) => {
    // Use the persistent test user email which should already exist
    await register(page, TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_USER_NAME);

    /**
     * ⛔ THIS CASE USED TO ASSERT A SECURITY REGRESSION, AND IT WOULD HAVE BEEN
     * "FIXED" BY REINTRODUCING ONE (moved to the ruling, 2026-09-06).
     *
     * It waited for the literal "This email is already registered." — copy the
     * product deliberately REMOVED. `app/register/page.tsx:383-416` renders an
     * anti-enumeration bridge (feature #60) whose comment is explicit: the
     * wording "must NOT confirm the account exists, NOR reveal its role
     * (brand / community / staff / admin) NOR whether a creator account is
     * already enabled". A stranger who types an email must not learn from the
     * answer whether it has an account.
     *
     * Restoring that sentence to make this green would hand back an account
     * ENUMERATION oracle. So the assertion now pins the property the product
     * actually guarantees, which is strictly more than the old one checked:
     * the bridge appears, it is hedged, and it does not confirm.
     *
     * This drift went unseen because a describe-scope `test.skip` was darkening
     * the whole authentication suite — see the note in the rate-limit test.
     */
    const bridge = page.getByTestId('existing-email-bridge');
    await expect(bridge).toBeVisible({ timeout: 10_000 });

    // Hedged, never confirmatory.
    await expect(bridge).toContainText('may already have an account');

    // ⛳ THE HALF THAT IS THE SECURITY PROPERTY. Any of these would confirm the
    // account exists, or leak which KIND of account it is.
    for (const leak of [
      'is already registered',
      'already exists',
      'brand',
      'community',
      'admin',
      'editor',
    ]) {
      await expect(bridge).not.toContainText(leak, { ignoreCase: true });
    }

    // It routes through the NORMAL login machinery with a FIXED callbackUrl —
    // never the email, never a role-specific login URL.
    const href = await bridge.getByRole('link').getAttribute('href');
    expect(href).toBe('/login?callbackUrl=%2Fenable-creator');
    expect(href).not.toContain(TEST_USER_EMAIL);
  });

  test('login with valid credentials — authenticated dashboard loads', async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);

    // Successful login redirects to /dashboard
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    // Incomplete creators see their onboarding checklist here. Authentication
    // must be proven by the session identity, not a retired greeting.
    const session = await page.request.get('/api/auth/session');
    expect(session.ok()).toBe(true);
    expect((await session.json()).user?.email).toBe(TEST_USER_EMAIL);
    await expect(page.getByRole('button', { name: 'User menu', exact: true }))
      .toBeVisible({ timeout: 10_000 });
  });

  test('login with wrong password — shows error', async ({ page }) => {
    // `null` destination: a rejected sign-in stays on /login by design, so the
    // helper must not wait for a landing page that will never arrive.
    await login(page, TEST_USER_EMAIL, 'WrongPassword999!', null);

    // Error message appears on the login page
    await expect(page.getByText('Invalid email or password')).toBeVisible({
      timeout: 10_000,
    });
    // Should still be on the login page
    await expect(page).toHaveURL(/\/login/);
  });

  test('log out — redirects away from dashboard', async ({ page }) => {
    // First log in
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });

    // Open the profile menu in the sidebar (click the user section at bottom)
    // The sidebar has a button with the user's initials and ChevronUp
    const profileButton = page.locator('nav').locator('..').locator('button').last();
    await profileButton.click();

    // Click "Log Out" in the popup menu
    await page.getByText('Log Out').click();

    // Should be redirected to the landing page or login
    await page.waitForURL(/(\/|\/login)$/, { timeout: 15_000 });
  });

  test('production login rate limit rejects the eleventh credential attempt', async ({ request }) => {
    test.skip(process.env.QA_PRODUCTION_AUTH !== '1',
      'Requires the separately owned sealed production-mode app; development limits are not production evidence');
    expect(process.env.QA_GUARD).toBeTruthy();
    const csrf = await request.get('/api/auth/csrf');
    expect(csrf.status()).toBe(200);
    const { csrfToken } = await csrf.json();
    expect(typeof csrfToken).toBe('string');
    expect(csrfToken.length).toBeGreaterThan(20);
    const email = uniqueEmail();
    const responses: number[] = [];
    // Exercise the actual password oracle used by the login page. NextAuth's
    // continuation only peeks at this budget and is not the consuming route.
    for (let i = 0; i < 11; i++) {
      const response = await request.post('/api/auth/2fa/start', {
        headers: { Origin: process.env.BASE_URL!, 'X-CSRF-Token': csrfToken },
        data: { email, password: 'invalid-local-fixture-password' },
      });
      responses.push(response.status());
    }
    expect(responses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(responses[10]).toBe(429);
  });
});
