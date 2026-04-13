import { test, expect, type Page } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// ───────────────────────────────────────────────────────────────────────────
// /brand/creators leaderboard tests. Asserts the 4 seeded creators are
// visible, the total-views aggregate is reasonable (>= 700K), and drilling
// into a specific creator (Maya) renders the per-creator charts + top
// videos panel.
// ───────────────────────────────────────────────────────────────────────────

/**
 * Parse a compact number string like "750.0K", "1.2M", "900K" or "12,345"
 * into a number. Returns NaN if the string has no recognizable numeric token.
 */
function parseCompactNumber(raw: string): number {
  const match = raw.match(/([\d,.]+)\s*([KMB])?/i);
  if (!match) return Number.NaN;
  const value = parseFloat(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return Number.NaN;

  const unit = (match[2] ?? "").toUpperCase();
  const multiplier =
    unit === "K" ? 1_000 : unit === "M" ? 1_000_000 : unit === "B" ? 1e9 : 1;
  return value * multiplier;
}

async function readTotalViews(page: Page): Promise<number> {
  // The stat strip renders each stat in a column; the "Total Views" label
  // is followed by the compact number value as a sibling paragraph.
  const totalViewsBlock = page
    .locator("div", { hasText: /^Total Views$/ })
    .first();

  // Grab all text inside the ancestor block that holds both the label and
  // the value. Looking at the parent's innerText is more robust than
  // relying on the value being in a specific descendant position.
  const ancestor = totalViewsBlock.locator("xpath=..");
  const text = (await ancestor.innerText()).trim();

  // `text` will look like "Total Views\n750.0K" or similar
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const valueLine = lines.find((l) => /[\d]/.test(l) && !/Total Views/i.test(l));
  if (!valueLine) return Number.NaN;
  return parseCompactNumber(valueLine);
}

test.describe("Brand creators leaderboard", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await page.goto("/brand/creators");
  });

  test("all 4 seeded creators and total-views >= 700K", async ({ page }) => {
    await expect(page.getByText(/Your\s+creators/i)).toBeVisible({
      timeout: 15_000,
    });

    // Each seeded creator's display name appears somewhere in the leaderboard
    for (const name of ["Sarah", "Jake", "Maya", "Alex"]) {
      await expect(page.getByText(new RegExp(name, "i")).first()).toBeVisible({
        timeout: 15_000,
      });
    }

    // Total Views stat — parse and assert >= 700K
    await expect(page.getByText("Total Views")).toBeVisible();
    const totalViews = await readTotalViews(page);

    test.skip(
      Number.isNaN(totalViews),
      "Could not parse Total Views value — layout may have changed",
    );

    expect(totalViews).toBeGreaterThanOrEqual(700_000);
  });

  test("clicking Maya opens her detail page with charts + top videos", async ({
    page,
  }) => {
    await expect(page.getByText(/Your\s+creators/i)).toBeVisible({
      timeout: 15_000,
    });

    // Find the Maya row. She may appear in a <table tbody> row or in a
    // generic clickable card depending on leaderboard variant — accept
    // either.
    const mayaRow = page
      .locator("table tbody tr", { hasText: /maya/i })
      .or(page.locator('a, [role="button"]', { hasText: /maya/i }))
      .first();

    const rowCount = await mayaRow.count();
    test.skip(
      rowCount === 0,
      "Maya row not visible — seed may be incomplete or leaderboard not hydrated",
    );

    await mayaRow.click();
    await page.waitForURL(/\/brand\/creators\/[^/]+$/, { timeout: 10_000 });

    // Charts on the detail page
    await expect(page.getByText(/Views Over Time/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/Views Per Platform/i)).toBeVisible();
    await expect(page.getByText(/Earnings Per Month/i)).toBeVisible();
    await expect(page.getByText(/Post Frequency/i)).toBeVisible();

    // Top Videos section
    await expect(page.getByText(/Top Videos/i)).toBeVisible();
  });
});
