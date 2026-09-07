/**
 * ONE real sign-in as the brand-linked creator (Sarah) for `e2e/creator/**`.
 * Same rate limit, same reason as `e2e/auth-brand.setup.ts`.
 */
import { test as setup } from "@playwright/test";
import { CREATOR_STORAGE_STATE } from "./helpers";
import { completeCreatorSetup } from "./helpers/onboarding";
import { loginAsCreator } from "./helpers/auth";

setup("authenticate once as a brand-linked creator", async ({ page }) => {
  await loginAsCreator(page);
  await completeCreatorSetup(page);
  await page.context().storageState({ path: CREATOR_STORAGE_STATE });
});
