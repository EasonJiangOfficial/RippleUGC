import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// Smoke-test the Invite Creators card on /brand/creators. We only exercise
// the UI (code visible, copy, regenerate) — no real email is sent.
test.describe("Brand invite flow", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await page.goto("/brand/creators");
    await expect(page.getByText(/Your\s+creators/i)).toBeVisible({
      timeout: 15_000,
    });
  });

  test("invite code is visible and can be copied", async ({ page, context }) => {
    // Grant clipboard permissions so the Copy button actually writes
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);

    // Expand the Invite Creators card
    const inviteHeader = page.getByRole("button", { name: /Invite Creators/i });
    await expect(inviteHeader).toBeVisible({ timeout: 10_000 });
    await inviteHeader.click();

    // Invite code label + code element visible
    await expect(page.getByText("Invite Code", { exact: true })).toBeVisible({
      timeout: 5_000,
    });

    // The code is rendered inside a <code> element — assert it's not empty
    const codeEl = page.locator("code").first();
    await expect(codeEl).toBeVisible();
    const code = (await codeEl.textContent())?.trim() ?? "";
    expect(code.length).toBeGreaterThan(0);
    expect(code).not.toBe("—");

    // Click Copy button → button flips to "Copied"
    await page.getByRole("button", { name: /^Copy$/ }).click();
    await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible({
      timeout: 3_000,
    });
  });

  test("regenerate confirms then rotates the invite code", async ({ page }) => {
    // Expand card
    await page.getByRole("button", { name: /Invite Creators/i }).click();

    const codeEl = page.locator("code").first();
    await expect(codeEl).toBeVisible({ timeout: 5_000 });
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
