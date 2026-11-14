/**
 * ONE real sign-in as the brand-linked creator (Sarah) for `e2e/creator/**`.
 * Same rate limit, same reason as `e2e/auth-brand.setup.ts`.
 * A fresh lane lands on /roadmap, not /dashboard: same fix as e2e/auth.setup.ts.
 */
import { test as setup } from "@playwright/test";
import { CREATOR_STORAGE_STATE } from "./helpers";
import {
  completeCreatorSetup,
  CREATOR_SIGNED_IN_URL,
  expectDashboardOpen,
} from "./helpers/onboarding";
import { CREATOR_EMAILS, loginAsCreator } from "./helpers/auth";

setup("authenticate once as a brand-linked creator", async ({ page }) => {
  await loginAsCreator(page, CREATOR_EMAILS[0], { expectURL: CREATOR_SIGNED_IN_URL });
  await completeCreatorSetup(page);
  await expectDashboardOpen(page);
  await page.context().storageState({ path: CREATOR_STORAGE_STATE });
});
