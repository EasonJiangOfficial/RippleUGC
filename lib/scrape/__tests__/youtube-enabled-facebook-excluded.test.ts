/**
 * Guard: enabling YouTube must NOT have enabled Facebook.
 *
 * On 2026-09-02 YouTube gained a real data source (the YouTube Data API v3,
 * lib/scrape/youtube-inspiration.ts) and was removed from four selector
 * exclusions plus the shared `isScrapablePlatform` predicate. Every one of
 * those places named "YouTube and Facebook" together, so the cheap mistake is
 * to delete the pair instead of the half. FACEBOOK still has NO data source
 * and none is planned: a Facebook creator row can never fill, so selecting or
 * offering one only ever burns a slot or lies to a user.
 *
 * A changed shared predicate has shipped four separate defects in this repo
 * before (see lib/inspiration/creator-hub.ts's history), which is why this
 * asserts the predicate, its lockstep twin, the selection filters, and the
 * user-facing add schema — not just one of them.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { isScrapablePlatform } from "@/lib/platform-display";
import {
  isEnrichablePlatform,
  enrichableMatchesScrapable,
  ENRICHABLE_PLATFORMS,
} from "@/lib/inspiration/auto-enrich-policy";
import { addSourceSchema } from "@/lib/inspiration/add-source-schema";

function source(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../../${relative}`, import.meta.url)),
    "utf8",
  );
}

describe("isScrapablePlatform after the YouTube enablement", () => {
  it("admits YouTube", () => {
    expect(isScrapablePlatform("YOUTUBE")).toBe(true);
    expect(isScrapablePlatform("youtube")).toBe(true);
  });

  it("STILL refuses Facebook", () => {
    expect(isScrapablePlatform("FACEBOOK")).toBe(false);
    expect(isScrapablePlatform("facebook")).toBe(false);
  });

  it("leaves Instagram and TikTok alone, and still refuses nonsense", () => {
    expect(isScrapablePlatform("INSTAGRAM")).toBe(true);
    expect(isScrapablePlatform("TIKTOK")).toBe(true);
    expect(isScrapablePlatform("MYSPACE")).toBe(false);
  });
});

describe("the enrichment gate moved in lockstep, and only that far", () => {
  it("YouTube is enrichable (caption-only, like TikTok); Facebook is not", () => {
    expect(isEnrichablePlatform("YOUTUBE")).toBe(true);
    expect(isEnrichablePlatform("FACEBOOK")).toBe(false);
    expect([...ENRICHABLE_PLATFORMS]).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
  });

  it("the scrapable/enrichable invariant still holds on every platform", () => {
    for (const p of ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK", "MYSPACE"]) {
      expect(enrichableMatchesScrapable(p), p).toBe(true);
    }
  });
});

describe("selection filters exclude Facebook and ONLY Facebook", () => {
  it("UNSYNCABLE_PLATFORMS (daily sync + stray rotation) is exactly [FACEBOOK]", () => {
    // Reached by BOTH selections through SCRAPE_ELIGIBLE_CREATOR_WHERE, so one
    // list drives worker/refresh-orchestrator-tick.ts's STRAY_ROTATION_WHERE
    // and lib/popular-creator-sync.ts's daily-sync selection at once.
    const src = source("lib/popular-creator-sync.ts");
    expect(src).toContain('const UNSYNCABLE_PLATFORMS = ["FACEBOOK"] as const;');
    expect(src).not.toContain('["YOUTUBE", "FACEBOOK"]');
  });

  it("the admin bulk-refresh selection skips FACEBOOK, not YOUTUBE", () => {
    const src = source("app/api/admin/inspiration/route.ts");
    expect(src).toContain('where: { platform: { not: "FACEBOOK" } },');
    expect(src).not.toContain('where: { platform: { not: "YOUTUBE" } },');
  });

  it("the admin PATCH no longer 501s a YouTube rescrape", () => {
    const src = source("app/api/admin/inspiration/route.ts");
    expect(src).not.toContain("YOUTUBE_SCRAPER_PENDING_MESSAGE");
    expect(src).not.toContain("{ status: 501 }");
  });
});

describe("the creator-facing add-a-competitor schema", () => {
  it("accepts a YouTube handle", () => {
    const parsed = addSourceSchema.safeParse({
      username: "@mrbeast",
      platform: "YOUTUBE",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.username).toBe("mrbeast");
  });

  it("REFUSES Facebook", () => {
    expect(
      addSourceSchema.safeParse({ username: "@brand", platform: "FACEBOOK" })
        .success,
    ).toBe(false);
  });

  it("still refuses a pasted URL or a display name on YouTube", () => {
    expect(
      addSourceSchema.safeParse({
        username: "https://www.youtube.com/@mrbeast",
        platform: "YOUTUBE",
      }).success,
    ).toBe(false);
    expect(
      addSourceSchema.safeParse({ username: "Mr Beast", platform: "YOUTUBE" })
        .success,
    ).toBe(false);
  });
});

describe("the add-a-competitor UI offers YouTube and not Facebook", () => {
  it("has a YouTube option in the platform picker", () => {
    const src = source("components/campaigns/InspirationSection.tsx");
    // The picker is the app's Radix Select since 2026-10-29 (was <option>).
    expect(src).toContain('<SelectItem value="YOUTUBE">YouTube</SelectItem>');
    expect(src).not.toContain('value="FACEBOOK"');
  });
});
