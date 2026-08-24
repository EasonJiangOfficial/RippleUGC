/**
 * Retired Tools surface — redirect contracts.
 *
 * - /tools is retired: it must ONLY redirect to the Auto Poster's ACCOUNTS
 *   MODAL (`ACCOUNTS_SURFACE_PATH`). Accounts management is no longer a tab
 *   either — the Auto Poster redesign (D5/D6) made it a modal.
 * - /dashboard/portfolio is the creator's shareable-portfolio editor (no
 *   longer a disabled redirect to /posts/create).
 * - The standalone /accounts route must NOT exist. This assertion is INVERTED
 *   from what it used to assert, deliberately: it used to guard that the page
 *   stayed a real route because it was the OAuth-callback target. That target
 *   moved (lib/accounts-surface.ts), and the page was deleted with it, so the
 *   guard now protects the opposite invariant — re-adding an `/accounts` route
 *   would silently give the app two accounts surfaces that can drift apart.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

function redirectDigest(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return String((e as { digest?: string })?.digest ?? "");
  }
  return "";
}

describe("retired Tools routes redirect into the Auto Poster", () => {
  it("/tools redirects to the Auto Poster's accounts modal", async () => {
    const { default: ToolsPage } = await import("@/app/tools/page");
    expect(redirectDigest(() => ToolsPage())).toContain(ACCOUNTS_SURFACE_PATH);
  });

  it("/dashboard/portfolio is the portfolio editor, not a redirect to /posts/create", async () => {
    const src = readFileSync(
      join(__dirname, "..", "..", "dashboard", "portfolio", "page.tsx"),
      "utf8",
    );
    expect(src).toContain("ProfileEditor");
    expect(src).not.toContain('redirect("/posts/create")');
  });

  it("the standalone /accounts route is GONE (its surface is a modal now)", () => {
    const accountsDir = join(__dirname, "..", "..", "accounts");
    expect(existsSync(join(accountsDir, "page.tsx"))).toBe(false);
    expect(existsSync(join(accountsDir, "layout.tsx"))).toBe(false);
  });

  it("its body still exists, as a component", () => {
    const moved = join(
      __dirname, "..", "..", "..",
      "components", "accounts", "AccountsContent.tsx",
    );
    expect(existsSync(moved)).toBe(true);
  });
});
