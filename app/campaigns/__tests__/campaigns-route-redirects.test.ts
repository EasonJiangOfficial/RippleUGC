/**
 * /campaigns route — thin redirect contract (UI cleanup batch 2).
 *
 * The campaigns page body moved into components/campaigns/CampaignsPageContent
 * (rendered by the Auto Poster's Campaigns tab); the /campaigns index route
 * must ONLY redirect to /posts/create?tab=campaigns. Deep links are preserved:
 * /campaigns/join, /campaigns/new and /campaigns/[id] are separate routes that
 * must keep existing untouched.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

describe("/campaigns is a thin redirect to the Auto Poster's Campaigns tab", () => {
  it("redirects to /posts/create?tab=campaigns", async () => {
    const { default: CampaignsPage } = await import("@/app/campaigns/page");
    // next/navigation redirect() throws NEXT_REDIRECT; the digest carries the
    // target URL — that IS the redirect happening.
    let caught: unknown;
    try {
      CampaignsPage();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(String((caught as { digest?: string })?.digest)).toContain(
      "/posts/create?tab=campaigns",
    );
  });

  it("deep-link routes still exist as separate pages (join / new / [id])", () => {
    const root = join(__dirname, "..");
    expect(existsSync(join(root, "join", "page.tsx"))).toBe(true);
    expect(existsSync(join(root, "new", "page.tsx"))).toBe(true);
    expect(existsSync(join(root, "[id]", "page.tsx"))).toBe(true);
  });
});
