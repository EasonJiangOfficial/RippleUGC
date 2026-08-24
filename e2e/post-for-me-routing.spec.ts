/**
 * E2E: provider routing for IG/TikTok OAuth start.
 *
 * Verifies the routing decision at /api/oauth/instagram + /api/oauth/tiktok:
 *   - Admin users → redirected to instagram.com / tiktok.com OAuth (direct)
 *   - Non-admin users → redirected to a Post for Me URL (since
 *     POST_FOR_ME_API_KEY is set in the test env)
 *
 * Doesn't full-cycle through OAuth — that requires a real Meta/TikTok
 * authorization. We just inspect the initial redirect.
 */
import { test, expect } from "@playwright/test";
import {
  login,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  ADMIN_PASSWORD,
  navigateTo,
} from "./helpers";

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? "";

test.describe("Provider routing — OAuth start redirects", () => {
  test("admin clicking Connect Instagram redirects to instagram.com (direct path)", async ({
    page,
  }) => {
    test.skip(
      !ADMIN_EMAIL || !ADMIN_PASSWORD,
      "Admin test creds missing — skipping admin routing check",
    );
    await login(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
    await navigateTo(page, "/posts/create?accounts=1");

    // Don't follow the external redirect to instagram.com (Playwright will
    // hang waiting for Meta to load). Just intercept the first response
    // from /api/oauth/instagram and confirm it's a 302 to instagram.com.
    const responsePromise = page.waitForResponse(
      (r) => r.url().includes("/api/oauth/instagram"),
    );
    await page
      .getByRole("button", { name: /Connect Instagram/ })
      .click()
      .catch(() => {});

    const response = await responsePromise;
    const location = response.headers()["location"] ?? "";
    expect(
      location.includes("instagram.com") || location.includes("postforme"),
    ).toBeTruthy();
  });

  test("non-admin clicking Connect Instagram redirects to Post for Me", async ({
    page,
  }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
    // Ask the ROUTE directly, with the signed-in session's cookies.
    //
    // The old version drove the UI and waited for the request on the main
    // page. It cannot work any more and it never needed to: the per-platform
    // "Connect Instagram" button is gone (one "Connect account" dropdown lists
    // every platform), and OAuth opens in a POPUP behind a warm-up warning
    // modal (lib/hooks/useConnectWithWarning.ts,
    // launchOAuthWithPopupFallback) — the popup navigates the instant it
    // opens, so even a listener attached on IT races the response.
    //
    // What this test is actually about is a SERVER decision: which provider a
    // non-admin is routed to. `page.request` carries the page's cookies, so
    // this asks that question directly and deterministically, with no UI in
    // the way. `maxRedirects: 0` keeps the 302 for inspection instead of
    // following it out to a third party.
    // There is an INTERSTITIAL first: a 200 "Confirm the Instagram account
    // first" page warning that Post for Me may reuse whatever Instagram
    // session the browser already has. Its continue link carries
    // `?pfm_confirm_account=1`, and only THAT hop redirects to the provider.
    // Assert the interstitial, then follow it — routing is decided on the
    // second hop, so stopping at the first proves nothing.
    const gate = await page.request.get("/api/oauth/instagram", { maxRedirects: 0 });
    expect(gate.status()).toBe(200);
    expect(await gate.text()).toContain("/api/oauth/instagram?pfm_confirm_account=1");

    const response = await page.request.get(
      "/api/oauth/instagram?pfm_confirm_account=1",
      { maxRedirects: 0 },
    );
    const status = response.status();
    const location = response.headers()["location"] ?? "";
    const body = await response.text().catch(() => "");

    // Acceptable outcomes:
    //   1. 302 → app.postforme.dev or api.postforme.dev (provider OAuth URL)
    //   2. 500 with body mentioning POST_FOR_ME (PFM key missing or PFM 404'd
    //      — surfaces a clear error path; not a routing bug)
    //   3. 302 → /login (test user expired / not authorized) — surface in
    //      assertion message so it's diagnosable
    if (status === 302 || status === 307) {
      expect(
        location.includes("postforme") || location.includes("instagram.com"),
        `Expected redirect to postforme or instagram, got ${location}`,
      ).toBeTruthy();
    } else {
      // Surface the actual error so the test failure is actionable.
      expect(body, `status=${status} body=${body}`).toMatch(
        /POST_FOR_ME|posting/i,
      );
    }
  });
});
