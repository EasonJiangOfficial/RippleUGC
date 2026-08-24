/**
 * ONE real brand sign-in for every spec under `e2e/brand/**`.
 *
 * The creator equivalent (`e2e/auth.setup.ts`) explains the rate limit this
 * exists to dodge. It did not help the brand block, because
 * `lib/auth/credentials.ts` counts attempts PER EMAIL: with the brand user
 * finally seeded, ~30 brand specs each signed in as
 * `testbrand@rippleugc.com` in their own `beforeEach`, and everything after
 * the tenth was handed "Too many attempts. Please try again later." on the
 * login page. The specs then failed on a missing heading, which reads as
 * stale copy and is not.
 */
import { test as setup } from "@playwright/test";
import { BRAND_STORAGE_STATE } from "./helpers";
import { loginAsBrand } from "./helpers/auth";

setup("authenticate once as the brand", async ({ page }) => {
  await loginAsBrand(page);

  // Dismiss the brand product tour, and bake that into the saved state.
  //
  // ⚠️ NOT COSMETIC. `lib/brand-tutorial-state.ts` drives a driver.js tour off
  // localStorage, and its overlay is a full-viewport SVG that INTERCEPTS
  // POINTER EVENTS: every click in every brand spec retried until the test
  // timed out, reported as "element is not stable". It is real first-run
  // behavior, so the tour is not a bug — but these specs are about the pages
  // underneath it, and there is a real key for "I have seen this".
  await page.evaluate(() => {
    localStorage.setItem("brand-tutorial-completed", "true");
    localStorage.removeItem("brand-tutorial-active");
  });

  await page.context().storageState({ path: BRAND_STORAGE_STATE });
});
