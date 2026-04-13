import { type Page } from "@playwright/test";

// ─── Seeded test credentials ────────────────────────────────────────────────
// These are created by the brand-platform seed script. Tests assume they
// already exist in the database when `npm run test:e2e` is invoked.

export const BRAND_EMAIL = "testbrand@rippleugc.com";
export const BRAND_PASSWORD = "TestBrand123!";

export const CREATOR_EMAILS = [
  "sarah@testcreator.com",
  "jake@testcreator.com",
  "maya@testcreator.com",
  "alex@testcreator.com",
] as const;

export const CREATOR_PASSWORD = "TestCreator123!";

// ─── Login helpers ──────────────────────────────────────────────────────────

/**
 * Log in at /login/brand and wait until we land on a brand page (either the
 * dashboard or the onboarding flow — both are acceptable post-login states).
 */
export async function loginAsBrand(page: Page): Promise<void> {
  await page.goto("/login/brand");
  await page.getByPlaceholder("Email address").fill(BRAND_EMAIL);
  await page.getByPlaceholder("Password").fill(BRAND_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/brand\/(dashboard|onboarding)|\/onboarding\/brand/, {
    timeout: 15_000,
  });
}

/**
 * Log in a creator at /login and wait until we land on /dashboard or /campaigns.
 */
export async function loginAsCreator(
  page: Page,
  email: string = CREATOR_EMAILS[0],
): Promise<void> {
  await page.goto("/login");
  await page.getByPlaceholder("Email address").fill(email);
  await page.getByPlaceholder("Password").fill(CREATOR_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/(dashboard|campaigns)(\/|$)/, { timeout: 15_000 });
}
