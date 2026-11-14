/**
 * ONE real sign-in as the brand-linked creator (Sarah) for `e2e/creator/**`.
 * Same rate limit, same reason as `e2e/auth-brand.setup.ts`.
 * `loginAsCreator` hands back a set-up creator (roadmap done, /dashboard open).
 */
import { test as setup } from "@playwright/test";
import { CREATOR_STORAGE_STATE } from "./helpers";
import { loginAsCreator } from "./helpers/auth";

setup("authenticate once as a brand-linked creator", async ({ page }) => {
  await loginAsCreator(page);
  await page.context().storageState({ path: CREATOR_STORAGE_STATE });
});
