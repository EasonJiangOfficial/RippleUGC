/**
 * Retired Tools surface — redirect contracts (UI cleanup batch 2).
 *
 * - /tools is retired: it must ONLY redirect to the Auto Poster's Accounts tab
 *   (/posts/create?tab=accounts). Accounts management renders there now.
 * - /dashboard/portfolio (formerly reachable via the Tools hub) is temporarily
 *   disabled: it must redirect to /posts/create. The feature's code is
 *   commented out pending re-enable, NOT deleted — its worker/API keep running.
 * - The standalone /accounts route must remain a real page (it is the
 *   OAuth-callback redirect target), NOT a redirect.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

function redirectDigest(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return String((e as { digest?: string })?.digest ?? "");
  }
  return "";
}

describe("retired Tools routes redirect into the Auto Poster", () => {
  it("/tools redirects to /posts/create?tab=accounts", async () => {
    const { default: ToolsPage } = await import("@/app/tools/page");
    expect(redirectDigest(() => ToolsPage())).toContain(
      "/posts/create?tab=accounts",
    );
  });

  it("/dashboard/portfolio (disabled feature) redirects to /posts/create", async () => {
    const { default: MyPortfolioPage } = await import(
      "@/app/dashboard/portfolio/page"
    );
    expect(redirectDigest(() => MyPortfolioPage())).toContain("/posts/create");
  });

  it("the standalone /accounts route still exists (OAuth-callback target)", () => {
    const accountsPage = join(
      __dirname,
      "..",
      "..",
      "accounts",
      "page.tsx",
    );
    expect(existsSync(accountsPage)).toBe(true);
  });
});
