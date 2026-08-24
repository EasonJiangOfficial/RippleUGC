import { type Page } from "@playwright/test";
import { login } from "../helpers";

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
// These delegate to the ONE shared `login()` in e2e/helpers.ts. They used to
// be a second hand-rolled copy of the sign-in form, and one redesign broke
// both copies independently — fixing either alone left the other silently
// dead. See the note above `login()` for why there is now exactly one.

/**
 * Log in at /login/brand and wait until we land on a brand page (either the
 * dashboard or the onboarding flow — both are acceptable post-login states).
 */
export async function loginAsBrand(page: Page): Promise<void> {
  await login(page, BRAND_EMAIL, BRAND_PASSWORD, null, {
    at: "/login/brand",
    clearCookies: true,
    expectURL: /\/brand\/(dashboard|onboarding)|\/onboarding\/brand/,
  });
}

/**
 * Log in a creator at /login and wait until we land on /dashboard or /campaigns.
 */
export async function loginAsCreator(
  page: Page,
  email: string = CREATOR_EMAILS[0],
): Promise<void> {
  await login(page, email, CREATOR_PASSWORD, null, {
    clearCookies: true,
    expectURL: /\/(dashboard|campaigns)(\/|$)/,
  });
}
