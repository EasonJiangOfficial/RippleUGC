import { test, expect, type Page } from "@playwright/test";
import { loginAsBrand, loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";
import { openBrandCampaign } from "../helpers/brand-campaign";

// ⚠️ NOT Sarah (CREATOR_EMAILS[0]). Each test here signs in twice for real —
// once as the brand, once as a creator — and `lib/auth/credentials.ts` meters
// `login:<email>` at ten per fifteen minutes PER EMAIL. Sarah is already the
// default for every other creator spec, so putting these two on her as well
// pushed her over the limit mid-run and the next spec to use her was handed
// "Invalid email or password" with correct credentials. Any roster member
// sees the same brand-set values, so a different one costs nothing.
const HANDSHAKE_CREATOR = CREATOR_EMAILS[1];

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



test.describe("Brand → creator: payment settings", () => {
  test("brand sets base pay → the creator sees it on her campaign view", async ({
    page,
  }) => {
    // ── Brand side: change Base Pay per Video to $50 ────────────────────
    await loginAsBrand(page);
    await page.goto("/brand/payments");

    await expect(
      page.getByRole("heading", { name: "Payment Structure" }),
    ).toBeVisible({ timeout: 15_000 });

    // ⚠️ The label reads "Base pay / video $" and the control carries the
    // accessible name "Base pay per video". This walked from the literal
    // string "Base Pay per Video ($)" — which the page has not rendered for
    // some time — through an xpath `following::input`, so it failed on the
    // label lookup and never reached the field. Select the input by its
    // accessible name and the xpath walk goes away with it.
    const basePayInput = page.getByRole("textbox", {
      name: "Base pay per video",
    });
    await expect(basePayInput).toBeVisible({ timeout: 10_000 });

    await basePayInput.fill("50");

    await page
      .getByRole("button", { name: /Save Payment Settings/i })
      .click();

    // Give the save toast time to surface (non-fatal if it doesn't appear).
    await page.waitForLoadState("networkidle");

    // ── Logout and switch to the handshake creator ────────────────────
    await logout(page);
    await loginAsCreator(page, HANDSHAKE_CREATOR);

    await openBrandCampaign(page);

    // Revenue Tracking section should show the updated $50
    await expect(
      page.getByRole("heading", { name: "Revenue Tracking" }),
    ).toBeVisible({ timeout: 15_000 });

    // The Revenue Tracking card renders the term as "Base pay" (the "/ video"
    // half is part of the VALUE: "$25.00 / video"). Matching the whole
    // sentence found nothing.
    await expect(page.getByText("Base pay", { exact: true }).first()).toBeVisible();

    // The displayed value is rendered as `$50` (or `$50.00`). Match the
    // dollar-prefixed 50 as a standalone visible element.
    const displayedValue = page.getByText(/^\$50(\.00)?$/).first();
    await expect(displayedValue).toBeVisible({ timeout: 10_000 });
  });
});

// NOTE: the "Brand → creator: approval mode" flow was removed along with the
// brand-approval system (Discord/Slack bots + the required-feedback toggle +
// on-site approval). Posts now publish without any approval gate.

test.describe("Brand → creator: default hashtags", () => {
  test("brand updates default hashtags → the creator sees them on campaign", async ({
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

    // ── Logout and switch to the handshake creator ────────────────────
    await logout(page);
    await loginAsCreator(page, HANDSHAKE_CREATOR);

    await openBrandCampaign(page);

    // The Default Hashtags card renders the raw string under the header.
    await expect(page.getByText("Default Hashtags & @mentions").first()).toBeVisible({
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
