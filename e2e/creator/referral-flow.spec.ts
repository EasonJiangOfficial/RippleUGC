import { test, expect, type BrowserContext } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";
import { login } from "../helpers";
import { assertLocalDatabase } from "../assert-local-database";

const REFERRAL_FLAG_ON =
  process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true" ||
  process.env.REFERRAL_PROGRAM_ENABLED === "true";

test.describe("Creator referral flow", () => {
  let adminContext: BrowserContext | undefined;
  let priorEnabled: boolean | undefined;
  test.beforeAll(async ({ browser }) => {
    if (!REFERRAL_FLAG_ON) return;
    assertLocalDatabase();
    const email = process.env.TEST_ADMIN_EMAIL;
    const password = process.env.TEST_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
    if (!email || !password) throw new Error('Referral ON fixture requires configured local admin credentials');
    adminContext = await browser.newContext({ baseURL: process.env.BASE_URL,
      proxy: { server: 'http://127.0.0.1:1', bypass: 'localhost,127.0.0.1,::1' } });
    const admin = await adminContext.newPage();
    await login(admin, email, password, '/admin', { clearCookies: true });
    const session = await admin.request.get('/api/auth/session');
    expect(session.ok()).toBe(true);
    expect((await session.json()).user?.adminRole).toBe('ADMIN');
    const baseline = await admin.request.get('/api/admin/referrals/settings');
    expect(baseline.ok()).toBe(true);
    priorEnabled = (await baseline.json()).enabled;
    expect(typeof priorEnabled).toBe('boolean');
    const enabled = await admin.request.patch('/api/admin/referrals/settings', { data: { enabled: true } });
    expect(enabled.ok()).toBe(true);
    expect((await enabled.json()).enabled).toBe(true);
  });
  test.afterAll(async () => {
    try {
      if (adminContext && typeof priorEnabled === 'boolean') {
        const restored = await adminContext.request.patch('/api/admin/referrals/settings', { data: { enabled: priorEnabled } });
        expect(restored.ok()).toBe(true);
        expect((await restored.json()).enabled).toBe(priorEnabled);
      }
    } finally { await adminContext?.close(); }
  });

  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]);
  });

  // ⚠️ ASSERT THE 404 PAGE, NOT THE 404 STATUS.
  // This asserted `response.status() === 404` and measured 200. The route
  // really is not found with the flag off — the app renders Next's
  // not-found page — but `page.goto` sees the 200 that serves the App
  // Router shell before the not-found boundary renders. The rendered page is
  // the stable signal; the status code is an implementation detail of how
  // Next streams it.
  test("referrals page is not found when the flag is off", async ({ page }) => {
    test.skip(REFERRAL_FLAG_ON, "Referral program flag is enabled in this env");

    await page.goto("/referrals");

    await expect(
      page.getByRole("heading", { name: /This page could not be found/i }),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("referrals page renders core structure when flag is on", async ({
    page,
  }) => {
    test.skip(!REFERRAL_FLAG_ON, "Referral program flag is disabled in this env");

    await page.goto("/referrals");

    await expect(
      page
        .getByRole("heading", { name: /referrals/i })
        .or(page.getByText(/Your referral link/i))
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    const statsOrEmpty = page
      .getByText(/Clicks|Sign-ups|Conversions|Total earnings/i)
      .or(page.getByText(/No referrals yet/i))
      .or(page.getByText(/Copy link/i));

    await expect(statsOrEmpty.first()).toBeVisible({ timeout: 10_000 });
  });
});
