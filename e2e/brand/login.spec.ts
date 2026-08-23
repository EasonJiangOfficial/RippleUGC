import { test, expect } from "@playwright/test";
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
    await page.goto("/login/brand");
    await page.locator('input[type="email"]').fill(BRAND_EMAIL);
    await page.locator('input[type="password"]').fill(BRAND_PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();

    await page.waitForURL(
      /\/brand\/(dashboard|onboarding)|\/onboarding\/brand/,
      { timeout: 15_000 },
    );
    expect(page.url()).toMatch(
      /\/brand\/(dashboard|onboarding)|\/onboarding\/brand/,
    );
  });

  test("brand signs in at /login (creator login) → error shown", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.locator('input[type="email"]').fill(BRAND_EMAIL);
    await page.locator('input[type="password"]').fill(BRAND_PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();

    // Copy on the page: "This is the creator login..."
    await expect(page.getByText(/creator login/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page).toHaveURL(/\/login(\?|$)/);
  });

  test("creator signs in at /login/brand → error shown", async ({ page }) => {
    await page.goto("/login/brand");
    await page.locator('input[type="email"]').fill(CREATOR_EMAILS[0]);
    await page.locator('input[type="password"]').fill(CREATOR_PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();

    // Copy on the page: "This is the brand login..."
    await expect(page.getByText(/brand login/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page).toHaveURL(/\/login\/brand/);
  });

  test("creator signs in at /login → lands on /dashboard", async ({ page }) => {
    await page.goto("/login");
    await page.locator('input[type="email"]').fill(CREATOR_EMAILS[0]);
    await page.locator('input[type="password"]').fill(CREATOR_PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();

    await page.waitForURL(/\/(dashboard|campaigns)(\/|$)/, { timeout: 15_000 });
    expect(page.url()).toMatch(/\/(dashboard|campaigns)(\/|$)/);
  });
});
