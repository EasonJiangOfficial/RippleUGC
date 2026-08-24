/**
 * Redirect contracts for the shareable creator portfolio:
 *   - /creators/[slug] permanently redirects to /portfolio/[slug]
 *   - /dashboard/profile redirects to /dashboard/portfolio
 */
import { readFileSync } from "node:fs";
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

describe("creator portfolio redirects", () => {
  it("/creators/[slug] permanently redirects to /portfolio/[slug]", async () => {
    const src = readFileSync(
      join(__dirname, "..", "creators", "[slug]", "page.tsx"),
      "utf8",
    );
    expect(src).toContain("permanentRedirect");
    expect(src).toContain("`/portfolio/${slug}`");

    const { default: Page } = await import("@/app/creators/[slug]/page");
    let digest = "";
    try {
      await Page({ params: Promise.resolve({ slug: "katie" }) });
    } catch (e) {
      digest = String((e as { digest?: string })?.digest ?? e);
    }
    expect(digest).toContain("/portfolio/katie");
  });

  it("/dashboard/profile redirects to /dashboard/portfolio", async () => {
    const { default: Page } = await import("@/app/dashboard/profile/page");
    expect(redirectDigest(() => Page())).toContain("/dashboard/portfolio");
  });
});
