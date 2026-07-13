/**
 * worker/scrape.ts — verifier round 1, item 3.
 *
 * worker/scrape.ts imports the real yt-dlp pinning/install logic at module
 * load (child_process spawns, filesystem checks) and starts a daily
 * self-heal `setInterval` — too heavy/side-effecting to import in a unit
 * test (mirrors the rationale in popular-creator-enrich-poll-widening.test.ts
 * for that worker). This suite instead asserts against the source text that
 * the scrapeQueue job processor calls `refreshPublicCreator` with the
 * explicit "bulk" tier — every job on this queue is cron/bulk-triggered
 * (rotation refreshes, tag-refresh, admin backfills), never a direct
 * interactive call (those call refreshPublicCreator straight from the API
 * route, bypassing the queue entirely — see
 * lib/scrape/__tests__/refresh-public-creator-tier.test.ts for the
 * default-stays-"interactive" coverage on that direct-call path).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = readFileSync(resolve(__dirname, "..", "scrape.ts"), "utf8");

describe("worker/scrape.ts — scrapeQueue processor passes 'bulk' tier (verifier round 1, item 3)", () => {
  it("calls refreshPublicCreator with the explicit 'bulk' tier", () => {
    expect(SRC).toMatch(/refreshPublicCreator\(creatorId,\s*"bulk"\)/);
  });

  it("MUTATION SMOKE: refreshPublicCreator(creatorId) with no tier arg (the old call) would fail the assertion above", () => {
    expect(SRC).not.toMatch(/refreshPublicCreator\(creatorId\)/);
  });
});
