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
// ⚠️ SELECT ON WHAT THE ELEMENTS *ARE*, NOT ON WHAT THEY *SAY* — the same rule,
// and the same bug, as e2e/helpers.ts#login. Both helpers typed into
// `getByPlaceholder("Email address")`; the redesigned login pages render
// `you@example.com`, so the locator matched nothing and every brand spec died
// on its first fill. Two copies of one login helper meant one redesign broke
// the suite in two places, and fixing either alone left the other silently
// dead.
//
// Each helper clears cookies first. The `setup` project seeds a signed-in
// CREATOR into every spec's storage state (see e2e/auth.setup.ts), and the
// already-signed-in guard would bounce these off /login before the form could
// render. "Log in as X" has to mean "start as nobody, then become X".

/**
 * Log in at /login/brand and wait until we land on a brand page (either the
 * dashboard or the onboarding flow — both are acceptable post-login states).
 */
export async function loginAsBrand(page: Page): Promise<void> {
  await page.context().clearCookies();
  await page.goto("/login/brand");
  await page.locator('input[type="email"]').fill(BRAND_EMAIL);
  await page.locator('input[type="password"]').fill(BRAND_PASSWORD);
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
  await page.context().clearCookies();
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(CREATOR_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/(dashboard|campaigns)(\/|$)/, { timeout: 15_000 });
}
