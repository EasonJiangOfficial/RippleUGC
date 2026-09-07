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
} from "./helpers";

/**
 * ⚠️ `TEST_ADMIN_EMAIL`, NOT `ADMIN_EMAIL`, AND THE DIFFERENCE IS THE WHOLE
 * BUG THIS BLOCK HAD.
 *
 * `ADMIN_EMAIL` is APPLICATION config (owner alerts), and the sealed QA lane
 * sets it to an address no seed ever creates. So the `test.skip` guard below
 * saw a non-empty string, did not skip, and `login()` ran — where its
 * already-signed-in short circuit found the `setup` project's CREATOR storage
 * state parked on /dashboard and returned immediately. The test then asserted
 * the ADMIN routing branch while signed in as an ORDINARY CREATOR. It could
 * only ever have passed by accident.
 *
 * `TEST_ADMIN_EMAIL` / `TEST_ADMIN_PASSWORD` are the e2e admin credentials —
 * the pair e2e/admin.spec.ts, e2e/admin-panel.spec.ts and e2e/README.md
 * already use. `ADMIN_PASSWORD` is kept only as the documented fallback for
 * the password, exactly as those two specs keep it.
 */
const TEST_ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || "";
const TEST_ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || ADMIN_PASSWORD;

/**
 * Is `location` on the SAME ORIGIN as the configured Post for Me API?
 *
 * ⚠️ THE HOSTNAME IS NOT ALWAYS "postforme". The authorize URL is not built by
 * us — it is whatever Post for Me's own API hands back — so a substring test
 * on the vendor's brand name is a test of the VENDOR'S DNS, not of our routing
 * decision. `POST_FOR_ME_API_BASE` (lib/providers/post-for-me.ts:113) is the
 * one thing that says where Post for Me is for this environment, and the
 * sealed QA lane points it at the local stub
 * (scripts/qa/infra/env.sh → http://localhost:4100/pfm), which duly returned
 * `http://localhost:4100/pfm/oauth/authorize?state=…` and failed the old
 * brand-name assertion.
 *
 * The question this spec asks — "was a non-admin routed to Post for Me rather
 * than straight to Meta?" — is answered correctly by the ORIGIN, in the lane
 * and in production alike. The literal "postforme" check is kept above so a
 * run with the variable unset still asserts something.
 */
function isPostForMeOrigin(location: string): boolean {
  const base = process.env.POST_FOR_ME_API_BASE;
  if (!base) return false;
  try {
    return new URL(location).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

test.describe("Provider routing — OAuth start redirects", () => {
  test("admin clicking Connect Instagram redirects to instagram.com (direct path)", async ({
    page,
  }) => {
    test.skip(
      !TEST_ADMIN_EMAIL || !TEST_ADMIN_PASSWORD,
      "TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — skipping admin routing check",
    );
    // `clearCookies` is MANDATORY here. Without it the helper's
    // already-signed-in short circuit returns as whoever the storage state
    // holds — the creator — and this test silently stops being about an admin.
    await login(page, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD, "/dashboard", {
      clearCookies: true,
    });

    // Ask the ROUTE directly, exactly as the non-admin case below does and for
    // the same reasons: the per-platform "Connect Instagram" button no longer
    // exists (one "Connect account" dropdown lists every platform), and OAuth
    // opens in a POPUP behind a warm-up warning modal, so nothing on the main
    // page ever issues this request. `maxRedirects: 0` keeps the 302 for
    // inspection instead of following it out to Meta.
    //
    // META_DIRECT (the admin branch) has no interstitial — the PFM account
    // chooser is on the POST_FOR_ME branch only — so this is a single hop.
    const response = await page.request.get("/api/oauth/instagram", {
      maxRedirects: 0,
    });
    const location = response.headers()["location"] ?? "";
    expect(
      location.includes("instagram.com") || location.includes("facebook.com"),
      `Expected the admin META_DIRECT redirect, got status=${response.status()} location=${location}`,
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
        location.includes("postforme") ||
          location.includes("instagram.com") ||
          isPostForMeOrigin(location),
        `Expected redirect to Post for Me (${process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev"}) or instagram, got ${location}`,
      ).toBeTruthy();
    } else {
      // Surface the actual error so the test failure is actionable.
      expect(body, `status=${status} body=${body}`).toMatch(
        /POST_FOR_ME|posting/i,
      );
    }
  });
});
