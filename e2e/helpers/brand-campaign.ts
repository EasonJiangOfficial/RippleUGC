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

/** Resolve the creator's seeded brand by identity, then use its current title.
 * Campaign labels can differ from the owning organization's name. */
export async function seededBrandCampaign(page: Page): Promise<{ id: string; name: string }> {
  const response = await page.request.get("/api/campaigns");
  expect(response.ok()).toBe(true);
  const campaigns = await response.json() as Array<{ id: string; name: string; brand?: { brandName?: string } }>;
  const matches = campaigns.filter((campaign) => campaign.brand?.brandName === SEEDED_BRAND_NAME);
  expect(matches, "One seeded campaign for this creator and brand").toHaveLength(1);
  return matches[0];
}

export async function openBrandCampaign(page: Page): Promise<void> {
  const campaign = await seededBrandCampaign(page);
  await page.goto("/campaigns");
  const card = page.getByRole("button").filter({ has: page.getByRole("heading", { name: campaign.name, exact: true }) });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click();
  await page.waitForURL(`**/campaigns/${campaign.id}`, { timeout: 15_000 });
}
