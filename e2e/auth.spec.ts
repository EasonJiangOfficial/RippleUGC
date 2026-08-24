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

  test('register with already-taken email shows warning', async ({ page }) => {
    // Use the persistent test user email which should already exist
    await register(page, TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_USER_NAME);

    // The page shows "This email is already registered." with a "Sign in instead" link
    await expect(
      page.getByText('This email is already registered.'),
    ).toBeVisible({ timeout: 10_000 });
  });

  test('login with valid credentials — dashboard loads', async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);

    // Successful login redirects to /dashboard
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    // Dashboard shows a time-based greeting
    await expect(
      page.getByText(/Good (morning|afternoon|evening)/),
    ).toBeVisible({ timeout: 10_000 });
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

  // Rate limit is relaxed in dev (500 attempts) so this test only runs in CI/production.
  // The middleware enforces 10 attempts per IP per 15 min in production.
  test.skip(!process.env.CI, 'Rate limit test only runs in CI (dev allows 500 attempts)');

  test('rate limit after too many wrong attempts — returns 429', async ({
    request,
  }) => {
    // Use a unique X-Forwarded-For so this test doesn't poison the rate-limit
    // bucket shared by all other tests (they all come from 127.0.0.1).
    const fakeIp = '198.51.100.99';
    const responses: number[] = [];

    for (let i = 0; i < 11; i++) {
      const res = await request.post('/api/auth/callback/credentials', {
        headers: { 'X-Forwarded-For': fakeIp },
        form: {
          email: 'ratelimit-test@example.com',
          password: 'wrong',
          csrfToken: 'fake',
          json: 'true',
        },
      });
      responses.push(res.status());
    }

    // At least the last response should be 429
    expect(responses).toContain(429);
  });
});
