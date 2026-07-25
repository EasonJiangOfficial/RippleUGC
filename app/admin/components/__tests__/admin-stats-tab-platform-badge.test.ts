/**
 * Regression guard for the "TT badge on a YouTube creator" bug (2026-07-24).
 *
 * The admin "Public Creators (N)" list derived its platform badge with a
 * BINARY ternary:
 *
 *     {c.platform === "INSTAGRAM" ? "IG" : "TT"}
 *
 * That is a fallback that LIES about the stored platform: every non-Instagram
 * row rendered "TT". Production has 127 YOUTUBE and 20 FACEBOOK PublicCreator
 * rows, and the list's own query (`orderBy: lastScrapedAt desc, take: 50`,
 * app/api/admin/inspiration/route.ts) applies NO platform filter — a probe of
 * production on 2026-07-24 found 31 of the 50 rendered rows were non-IG/non-TT
 * and therefore badged "TT" incorrectly. Clicking refresh on one returned the
 * YouTube-not-implemented 501, which is what the bug report described as
 * "TikTok creators fail with can't refresh YouTube creators".
 *
 * The stored `platform` was CORRECT for every row — no data repair is needed.
 * The fix is in the derivation: `platformShortLabel` (lib/platform-display.ts),
 * which is unit-tested in lib/__tests__/platform-display.test.ts.
 *
 * This file pins the CALL SITE, which those unit tests cannot: re-inlining the
 * binary ternary here would leave the helper green while re-introducing the
 * bug. Source-level assertion (same idiom as
 * lib/__tests__/public-creator-lower-username-idx-migration.test.ts) because
 * AdminStatsTab is a ~1100-line recharts-heavy component whose full mount
 * would test everything except the one line that matters.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const source = readFileSync(
  join(process.cwd(), "app", "admin", "components", "AdminStatsTab.tsx"),
  "utf-8",
);

describe("AdminStatsTab — public-creator platform badge", () => {
  it("derives the badge via platformShortLabel, not a hand-rolled ternary", () => {
    expect(source).toContain("platformShortLabel(c.platform)");
  });

  it("imports the shared helpers from lib/platform-display", () => {
    expect(source).toMatch(
      /import\s*\{[^}]*platformShortLabel[^}]*\}\s*from\s*"@\/lib\/platform-display"/s,
    );
  });

  it("no longer contains the binary IG-or-TT fallback that mislabelled YouTube", () => {
    // The exact shape of the bug — any revival of it fails here.
    expect(source).not.toMatch(/===\s*"INSTAGRAM"\s*\?\s*"IG"\s*:\s*"TT"/);
  });

  it("gates the per-creator refresh button on isScrapablePlatform", () => {
    // A YouTube/Facebook row has no worker scraper: PATCH
    // /api/admin/inspiration returns 501 for YOUTUBE and the refresh path
    // falls into `unsupported-platform:` for FACEBOOK. The button must not
    // promise an action that always fails.
    expect(source).toContain("!isScrapablePlatform(c.platform)");
  });
});
