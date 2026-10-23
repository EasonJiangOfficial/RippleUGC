/**
 * E2E: provider routing for IG/TikTok OAuth start.
 *
 * Verifies the routing decision at /api/oauth/instagram + /api/oauth/tiktok:
 *   - Admin users → Post for Me, like normal creators; only REVIEWER is direct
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

async function expectPostForMeRedirect(page: import("@playwright/test").Page) {
  const gate = await page.request.get("/api/oauth/instagram", { maxRedirects: 0 });
  expect(gate.status()).toBe(200);
  expect(await gate.text()).toContain("/api/oauth/instagram?pfm_confirm_account=1");
  const response = await page.request.get("/api/oauth/instagram?pfm_confirm_account=1", { maxRedirects: 0 });
  expect([302, 307]).toContain(response.status());
  const location = response.headers()["location"] ?? "";
  expect(location.includes("postforme") || isPostForMeOrigin(location)).toBe(true);
  expect(location).not.toMatch(/instagram\.com|facebook\.com/);
}

test.describe("Provider routing — OAuth start redirects", () => {
  test("admin clicking Connect Instagram uses Post for Me", async ({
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

    const session = await page.request.get("/api/auth/session");
    expect((await session.json()).user?.adminRole).toBe("ADMIN");
    await expectPostForMeRedirect(page);

  });

  test("non-admin clicking Connect Instagram redirects to Post for Me", async ({
    page,
  }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
    await expectPostForMeRedirect(page);

  });
});
