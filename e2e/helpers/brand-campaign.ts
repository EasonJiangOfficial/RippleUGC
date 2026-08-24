/**
 * Open the seeded brand campaign from the creator's UGC Deals page.
 *
 * ⚠️ WHY THIS EXISTS. Four creator specs each hand-rolled
 * `page.locator('a[href*="/campaigns/"]').first()` and then
 * `test.skip(count === 0, "brand membership may not be seeded")`. The
 * membership IS seeded — the brand campaign renders under "Partnered Brands"
 * as a BUTTON, not an anchor, so the locator matched nothing and every one of
 * those specs skipped itself with a message blaming the seed. A skip that
 * blames a fixture for a selector bug is worse than a failure: it reads as
 * expected.
 */

import { expect, type Page } from "@playwright/test";

/** Brand name seeded by e2e/seed-brand-platform.ts. */
export const SEEDED_BRAND_NAME = "Acme Corp";

/**
 * Navigate to the creator's brand campaign detail page. Throws if the
 * Partnered Brands card is absent — that IS a seeding failure, and it should
 * fail loudly rather than skip.
 */
export async function openBrandCampaign(page: Page): Promise<void> {
  await page.goto("/campaigns");

  const brandCard = page
    .getByRole("button", { name: new RegExp(SEEDED_BRAND_NAME, "i") })
    .first();
  await expect(brandCard).toBeVisible({ timeout: 15_000 });
  await brandCard.click();

  await page.waitForURL(/\/campaigns\/[^/]+$/, { timeout: 15_000 });
}
