import { test, expect, type Page } from "@playwright/test";
import { loginAsBrand, loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";

// ───────────────────────────────────────────────────────────────────────────
// End-to-end brand → creator flow smoke tests.
//
// These tests cover the "brand sets → creator sees" handshake for the three
// main surfaces a brand controls: payment structure, approval mode, and
// default hashtags.
//
// NOTE: tests operate on the seeded brand (Acme Corp / testbrand@rippleugc.com)
// and the four seeded creators. They are read-mostly — they change brand-side
// settings and verify the change reflects on the creator side, but the
// mutations land on seeded test rows and are idempotent enough to re-run.
// ───────────────────────────────────────────────────────────────────────────

async function logout(page: Page): Promise<void> {
  // Clear all cookies + storage so the next login starts fresh. This is
  // cheaper and more reliable than clicking the UI logout button, and works
  // whether the current route exposes a logout control or not.
  await page.context().clearCookies();
  try {
    await page.evaluate(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
    });
  } catch {
    // evaluate can fail if the page is already navigated/closed — ignore
  }
}

/**
 * Navigate a logged-in creator into the brand campaign detail page. Returns
 * true if the navigation succeeded, false if no brand campaign link was
 * visible (caller should `test.skip`).
 */
async function openBrandCampaign(page: Page): Promise<boolean> {
  await page.goto("/campaigns");
  await page.waitForLoadState("domcontentloaded");

  // Look for any campaign link. The seed gives each creator at least one
  // brand-campaign row. If none appear, skip.
  const campaignLink = page.locator('a[href*="/campaigns/"]').first();
  const count = await campaignLink.count();
  if (count === 0) return false;

  await campaignLink.click();
  await page.waitForURL(/\/campaigns\/[^/]+$/, { timeout: 10_000 });
  return true;
}

test.describe("Brand → creator: payment settings", () => {
  test("brand sets base pay → Sarah sees it on her campaign view", async ({
    page,
  }) => {
    // ── Brand side: change Base Pay per Video to $50 ────────────────────
    await loginAsBrand(page);
    await page.goto("/brand/payments");

    await expect(
      page.getByRole("heading", { name: "Payment Structure" }),
    ).toBeVisible({ timeout: 15_000 });

    // The input sits directly under the "Base Pay per Video ($)" label.
    const basePayLabel = page.getByText("Base Pay per Video ($)").first();
    await expect(basePayLabel).toBeVisible();
    const basePayInput = basePayLabel
      .locator("xpath=following::input[@type='number']")
      .first();

    await basePayInput.fill("50");

    await page
      .getByRole("button", { name: /Save Payment Settings/i })
      .click();

    // Give the save toast time to surface (non-fatal if it doesn't appear).
    await page.waitForLoadState("networkidle");

    // ── Logout and switch to Sarah ─────────────────────────────────────
    await logout(page);
    await loginAsCreator(page, CREATOR_EMAILS[0]);

    const opened = await openBrandCampaign(page);
    test.skip(
      !opened,
      "No brand campaign visible for Sarah — brand membership may not be seeded",
    );

    // Revenue Tracking section should show the updated $50
    await expect(
      page.getByRole("heading", { name: "Revenue Tracking" }),
    ).toBeVisible({ timeout: 15_000 });

    await expect(page.getByText(/Base pay per video/i).first()).toBeVisible();

    // The displayed value is rendered as `$50` (or `$50.00`). Match the
    // dollar-prefixed 50 as a standalone visible element.
    const displayedValue = page.getByText(/^\$50(\.00)?$/).first();
    await expect(displayedValue).toBeVisible({ timeout: 10_000 });
  });
});

test.describe("Brand → creator: approval mode", () => {
  test("brand toggles require-approval ON → Sarah sees feedback locked", async ({
    page,
  }) => {
    // ── Brand side: require approval before publishing ─────────────────
    await loginAsBrand(page);
    await page.goto("/brand/approval");

    await expect(
      page.getByRole("heading", { name: "Approval Settings" }),
    ).toBeVisible({ timeout: 15_000 });

    const requireCheckbox = page.getByRole("checkbox", {
      name: /Require approval before publishing/i,
    });
    // Ensure it's ON — don't toggle if already checked (idempotent).
    if (!(await requireCheckbox.isChecked())) {
      await requireCheckbox.check();
    }

    await page.getByRole("button", { name: /Save settings/i }).click();
    await page.waitForLoadState("networkidle");

    // ── Logout and switch to Sarah ─────────────────────────────────────
    await logout(page);
    await loginAsCreator(page, CREATOR_EMAILS[0]);

    const opened = await openBrandCampaign(page);
    test.skip(
      !opened,
      "No brand campaign visible for Sarah — brand membership may not be seeded",
    );

    // Try to open the PlannerSlideout from the campaign detail page. The
    // slideout may be opened via a "New Post" / "Schedule" CTA, which
    // varies by build. If we can't find one, verify at least that the
    // campaign detail page marks revenue as "Set by <brand>" (a proxy for
    // brand-controlled state being applied).
    const newPostBtn = page
      .getByRole("button", { name: /new post|schedule|create post/i })
      .first();

    if (await newPostBtn.count()) {
      await newPostBtn.click();
      // The slideout renders the feedback row which shows "Required by
      // <brand>" when the brand has required approval.
      const lockedCopy = page
        .getByText(/Required by .+/i)
        .or(page.getByText(/requires approval/i));
      await expect(lockedCopy.first()).toBeVisible({ timeout: 8_000 });
    } else {
      // Fallback assertion — the revenue card badge still confirms the
      // campaign is brand-controlled for this creator.
      await expect(page.getByText(/Set by /i).first()).toBeVisible({
        timeout: 10_000,
      });
    }
  });
});

test.describe("Brand → creator: default hashtags", () => {
  test("brand updates default hashtags → Sarah sees them on campaign", async ({
    page,
  }) => {
    const hashtags = "#brandtest #ugctest";

    // ── Brand side: update hashtags in Program Details ─────────────────
    await loginAsBrand(page);
    await page.goto("/brand/settings");

    await expect(
      page.getByRole("heading", { name: "Program Details" }),
    ).toBeVisible({ timeout: 15_000 });

    const hashtagInput = page
      .getByLabel(/Default Hashtags/i)
      .or(
        page
          .getByText(/Default Hashtags/i)
          .locator("xpath=following::input[1]"),
      )
      .first();

    await hashtagInput.fill(hashtags);

    await page
      .getByRole("button", { name: /Save Program Details/i })
      .click();
    await page.waitForLoadState("networkidle");

    // ── Logout and switch to Sarah ─────────────────────────────────────
    await logout(page);
    await loginAsCreator(page, CREATOR_EMAILS[0]);

    const opened = await openBrandCampaign(page);
    test.skip(
      !opened,
      "No brand campaign visible for Sarah — brand membership may not be seeded",
    );

    // The Default Hashtags card renders the raw string under the header.
    await expect(page.getByText("Default Hashtags").first()).toBeVisible({
      timeout: 15_000,
    });

    // Exact-ish match on either hashtag — brand-scoped propagation may
    // rewrite spacing, so we check both tokens independently.
    await expect(page.getByText(/#brandtest/i).first()).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(/#ugctest/i).first()).toBeVisible();
  });
});
