import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// Smoke-test the Invite creators card on /brand/creators. We only exercise
// the UI (code visible, copy, regenerate) — no real email is sent.
//
// ⚠️ TWO THINGS HAD TO CHANGE HERE, AND ONLY ONE OF THEM WAS A SELECTOR.
//
// 1. The card is no longer collapsible. It was `button "Invite Creators"`
//    that expanded a panel; it is now a plain `heading "Invite creators"`
//    with the panel always open, so `getByRole("button", ...)` matched
//    nothing and the click that followed never happened.
// 2. The invite code lives on the BRAND'S OWN campaign — `/api/brand/
//    campaigns` derives `isProgramCampaign` as `campaign.userId === brandId`.
//    The seed created brand campaigns owned by each CREATOR and none owned by
//    the brand, so the card rendered a literal "—" with Copy and Regenerate
//    disabled. That is correct product behavior for a brand with no program;
//    it was the seed that was incomplete. `e2e/seed-brand-platform.ts` now
//    creates the program campaign with an invite code.
test.describe("Brand invite flow", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await page.goto("/brand/creators");
    await expect(page.getByText(/Your\s+creators/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole("heading", { name: "Invite creators" }).first(),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("invite code is visible and can be copied", async ({ page, context }) => {
    // Grant clipboard permissions so the Copy button actually writes
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);

    // Invite code label + code element visible
    await expect(page.getByText("Invite Code", { exact: true })).toBeVisible({
      timeout: 5_000,
    });

    // The code is rendered inside a <code> element. ⚠️ POLL, do not read once:
    // OrgInviteCreatorsCard renders "—" until its own fetch resolves, and the
    // heading this spec waits on is painted before that. Reading the text
    // immediately caught the placeholder and failed as though the brand had
    // no invite code.
    const codeEl = page.locator("code").first();
    await expect(codeEl).toBeVisible();
    await expect
      .poll(async () => (await codeEl.textContent())?.trim() ?? "", {
        timeout: 10_000,
        intervals: [250, 500, 1000],
      })
      .not.toBe("—");
    const code = (await codeEl.textContent())?.trim() ?? "";
    expect(code.length).toBeGreaterThan(0);

    // Click Copy button → button flips to "Copied"
    await page.getByRole("button", { name: /^Copy$/ }).click();
    await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible({
      timeout: 3_000,
    });
  });

  test("regenerate confirms then rotates the invite code", async ({ page }) => {
    const codeEl = page.locator("code").first();
    await expect(codeEl).toBeVisible({ timeout: 5_000 });
    // Same race as above — wait for the real code before capturing it, or
    // "rotated away from —" passes for the wrong reason.
    await expect
      .poll(async () => (await codeEl.textContent())?.trim() ?? "", {
        timeout: 10_000,
        intervals: [250, 500, 1000],
      })
      .not.toBe("—");
    const before = (await codeEl.textContent())?.trim() ?? "";
    expect(before.length).toBeGreaterThan(0);

    // Regenerate triggers a window.confirm — auto-accept
    page.once("dialog", (dialog) => {
      void dialog.accept();
    });

    await page.getByRole("button", { name: /Regenerate/i }).click();

    // Wait for the code to visibly change (regen API returns a new value)
    await expect
      .poll(
        async () => (await codeEl.textContent())?.trim() ?? "",
        { timeout: 10_000, intervals: [250, 500, 1000] },
      )
      .not.toBe(before);
  });
});
