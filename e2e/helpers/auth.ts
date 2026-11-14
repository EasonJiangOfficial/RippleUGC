import { type Page } from "@playwright/test";
import { login } from "../helpers";
import {
  completeCreatorSetup,
  CREATOR_SIGNED_IN_URL,
  expectDashboardOpen,
} from "./onboarding";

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
 * Is this context ALREADY signed in as `email`?
 *
 * The whole point of the per-identity storage states
 * (`BRAND_STORAGE_STATE` / `CREATOR_STORAGE_STATE`) is that a spec starts
 * authenticated and spends none of the ten sign-in attempts
 * `lib/auth/credentials.ts` allows per email per 15 minutes. `login()` has its
 * own short circuit for exactly this, but it is disabled whenever the caller
 * names a non-default sign-in page — and a brand always does (`/login/brand`).
 * So the brand check has to happen here.
 *
 * Reads the session endpoint rather than a page: no navigation, no sign-in
 * form, nothing for `__tests__/e2e-single-login-helper.test.ts` to object to.
 */
async function alreadySignedInAs(page: Page, email: string): Promise<boolean> {
  try {
    const res = await page.request.get("/api/auth/session");
    if (!res.ok()) return false;
    const session = (await res.json()) as { user?: { email?: string } };
    return session?.user?.email?.toLowerCase() === email.toLowerCase();
  } catch {
    // A context with no cookies at all can fail the request outright. "Not
    // signed in" is the safe answer: the caller then does a real sign-in.
    return false;
  }
}

/**
 * Log in at /login/brand and wait until we land on a brand page (either the
 * dashboard or the onboarding flow — both are acceptable post-login states).
 *
 * A no-op when the `brand` Playwright project's storage state is already
 * loaded, which is the normal case.
 */
export async function loginAsBrand(page: Page): Promise<void> {
  if (await alreadySignedInAs(page, BRAND_EMAIL)) return;
  await login(page, BRAND_EMAIL, BRAND_PASSWORD, null, {
    at: "/login/brand",
    clearCookies: true,
    expectURL: /\/brand\/(dashboard|onboarding)|\/onboarding\/brand/,
  });
}

/**
 * Log in a creator at /login. Also a no-op when already signed in as that
 * creator.
 *
 * ⚠️ NO `expectURL` ANY MORE. It waited for `/dashboard|/campaigns`, and the
 * app's post-login landing is `/posts/create`
 * (`lib/account-home.ts#resolveLoginRedirect`) — so every caller timed out on
 * a page the app was never going to serve, exactly the stale-assumption shape
 * documented above `login()`. Falling through to the helper's default
 * `landOn: '/dashboard'` uses the product's own `?callbackUrl=` deep link
 * instead of guessing where it lands.
 *
 * Hands back a SET-UP creator: a creator whose roadmap is unfinished (every
 * fresh lane) lands on /roadmap, not /dashboard, so this accepts either, runs
 * the roadmap self-checkoff, then proves /dashboard opens.
 */
export async function loginAsCreator(
  page: Page,
  email: string = CREATOR_EMAILS[0],
): Promise<void> {
  if (await alreadySignedInAs(page, email)) return;
  // ⚠️ `clearCookies` is required, not tidiness. `login()` short-circuits on
  // "am I already signed in?" by loading `landOn` and checking it did not
  // bounce to /login — which is true when SOMEBODY ELSE is signed in. A
  // creator spec that lives under e2e/brand/** starts with the BRAND's
  // storage state, so without this it silently kept the brand's session and
  // then failed looking for creator-only UI.
  await login(page, email, CREATOR_PASSWORD, "/dashboard", {
    clearCookies: true,
    expectURL: CREATOR_SIGNED_IN_URL,
  });
  await completeCreatorSetup(page);
  await expectDashboardOpen(page);
}
