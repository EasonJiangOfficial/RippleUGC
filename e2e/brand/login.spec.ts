import { test, expect } from "@playwright/test";
import { login } from "../helpers";
import {
  BRAND_EMAIL,
  BRAND_PASSWORD,
  CREATOR_EMAILS,
  CREATOR_PASSWORD,
} from "../helpers/auth";

// Role-based login guards. The app enforces that brands sign in via
// /login/brand and creators via /login; cross-role attempts show an error
// and sign the user out instead of redirecting.
test.describe("Role-based login guards", () => {
  // Every test here signs in from scratch to prove a ROLE guard, so it must
  // not inherit the signed-in creator that the `setup` project puts in the
  // default storage state — the already-signed-in guard would bounce these
  // off /login before the form rendered.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("brand signs in at /login/brand → lands on brand dashboard or onboarding", async ({
    page,
  }) => {
    await login(page, BRAND_EMAIL, BRAND_PASSWORD, null, {
      at: "/login/brand",
      expectURL: /\/brand\/(dashboard|onboarding)|\/onboarding\/brand/,
    });
    expect(page.url()).toMatch(
      /\/brand\/(dashboard|onboarding)|\/onboarding\/brand/,
    );
  });

  test("brand signs in at /login (creator login) → error shown", async ({
    page,
  }) => {
    await login(page, BRAND_EMAIL, BRAND_PASSWORD, null);

    // Copy on the page: "This is the creator login..."
    await expect(page.getByText(/creator login/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page).toHaveURL(/\/login(\?|$)/);
  });

  test("creator signs in at /login/brand → error shown", async ({ page }) => {
    await login(page, CREATOR_EMAILS[0], CREATOR_PASSWORD, null, {
      at: "/login/brand",
    });

    // Copy on the page: "This is the brand login..."
    await expect(page.getByText(/brand login/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page).toHaveURL(/\/login\/brand/);
  });

  // ⚠️ The creator's post-login landing is `/posts/create`, not `/dashboard`
  // — `lib/account-home.ts#resolveLoginRedirect` falls back through
  // `safeInternalPath(raw, "/posts/create")`. This test waited for
  // `/dashboard|/campaigns` and timed out on a page the app was never going
  // to serve. What it is actually guarding is that a creator signing in at
  // the CREATOR page is let through, so it asserts the landing the product
  // really has.
  test("creator signs in at /login → lands on the creator app", async ({
    page,
  }) => {
    await login(page, CREATOR_EMAILS[0], CREATOR_PASSWORD, null, {
      expectURL: /\/(posts\/create|dashboard|campaigns)(\/|$)/,
    });
    expect(page.url()).toMatch(/\/(posts\/create|dashboard|campaigns)(\/|$)/);
  });
});
