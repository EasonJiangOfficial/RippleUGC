/**
 * Backfill selection + CLI policy.
 *
 * `scripts/backfill-auto-enrich.ts` runs against the PRODUCTION database, so
 * the two properties that could quietly do damage are pinned here rather than
 * trusted: `--dry-run` really is the default, and the eligible-row filter
 * distinguishes "waiting on the daily budget" (retryable) from "terminally
 * dead" (never again).
 */
import { describe, it, expect } from "vitest";
import {
  parseBackfillArgs,
  pendingEnrichmentWhere,
  enrichablePlatformsForPrisma,
  DEFAULT_BACKFILL_CHUNK,
} from "@/lib/inspiration/auto-enrich-backfill";

describe("parseBackfillArgs — dry run is the default", () => {
  it("does NOT apply with no arguments", () => {
    expect(parseBackfillArgs([]).apply).toBe(false);
  });

  it("does NOT apply for unrelated flags", () => {
    expect(parseBackfillArgs(["--limit=10", "--strays-only"]).apply).toBe(false);
  });

  it("does NOT apply for a NEAR-MISS flag — a fuzzy match here would mutate production", () => {
    expect(parseBackfillArgs(["--apply=true"]).apply).toBe(false);
    expect(parseBackfillArgs(["--applying"]).apply).toBe(false);
    expect(parseBackfillArgs(["apply"]).apply).toBe(false);
    expect(parseBackfillArgs(["-apply"]).apply).toBe(false);
  });

  it("applies ONLY for the exact `--apply` token", () => {
    expect(parseBackfillArgs(["--apply"]).apply).toBe(true);
    expect(parseBackfillArgs(["--limit=5", "--apply"]).apply).toBe(true);
  });

  it("defaults chunk to the worker's own batch ceiling and rejects nonsense", () => {
    expect(parseBackfillArgs([]).chunk).toBe(DEFAULT_BACKFILL_CHUNK);
    expect(parseBackfillArgs(["--chunk=0"]).chunk).toBe(DEFAULT_BACKFILL_CHUNK);
    expect(parseBackfillArgs(["--chunk=-5"]).chunk).toBe(DEFAULT_BACKFILL_CHUNK);
    expect(parseBackfillArgs(["--chunk=abc"]).chunk).toBe(DEFAULT_BACKFILL_CHUNK);
    expect(parseBackfillArgs(["--chunk=25"]).chunk).toBe(25);
    expect(parseBackfillArgs(["--chunk=7.9"]).chunk).toBe(7);
  });

  it("treats a missing/invalid limit as uncapped", () => {
    expect(parseBackfillArgs([]).limit).toBeNull();
    expect(parseBackfillArgs(["--limit=0"]).limit).toBeNull();
    expect(parseBackfillArgs(["--limit=50"]).limit).toBe(50);
  });

  it("parses --strays-only", () => {
    expect(parseBackfillArgs([]).straysOnly).toBe(false);
    expect(parseBackfillArgs(["--strays-only"]).straysOnly).toBe(true);
  });
});

describe("pendingEnrichmentWhere — eligible rows", () => {
  const now = new Date("2026-07-26T12:00:00.000Z");

  it("requires un-enriched AND not terminally dead", () => {
    const w = pendingEnrichmentWhere(false, now) as Record<string, unknown>;
    expect(w.enrichedAt).toBeNull();
    expect(w.unEnrichable).toBe(false);
  });

  it("treats a budget deferral as RETRYABLE — included once elapsed, excluded while pending", () => {
    // The task-#46 rule restated as a filter: an `asrDeferredUntil` in the
    // future is skipped for THIS run but never marked dead, so a later run
    // picks the row up untouched.
    const w = pendingEnrichmentWhere(false, now) as Record<string, unknown>;
    expect(w.OR).toEqual([
      { asrDeferredUntil: null },
      { asrDeferredUntil: { lte: now } },
    ]);
  });

  it("never selects a platform with no source/enricher", () => {
    const w = pendingEnrichmentWhere(false, now) as {
      creator: { platform: { in: string[] } };
    };
    // YouTube joined the set on 2026-09-02 with the Data API v3 source.
    // FACEBOOK is the one platform still with no source at all.
    expect(w.creator.platform.in).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    expect(w.creator.platform.in).not.toContain("FACEBOOK");
  });

  it("does NOT narrow by creator scope by default", () => {
    const w = pendingEnrichmentWhere(false, now) as {
      creator: Record<string, unknown>;
    };
    expect(w.creator).not.toHaveProperty("isPopular");
    expect(w.creator).not.toHaveProperty("refreshTargets");
  });

  it("--strays-only narrows to rows the recurring poll structurally cannot reach", () => {
    const w = pendingEnrichmentWhere(true, now) as {
      creator: Record<string, unknown>;
    };
    expect(w.creator.isPopular).toBe(false);
    // Negated CAMPAIGN_LINKED_INSPIRATION_WHERE — keep in sync with
    // lib/popular-creator-sync.ts.
    expect(w.creator.refreshTargets).toEqual({
      none: {
        campaignLinks: {
          some: { campaign: { archivedAt: null, isMaster: false } },
        },
      },
    });
  });
});

describe("enrichablePlatformsForPrisma", () => {
  it("returns a fresh array so a caller cannot mutate the shared constant", () => {
    const a = enrichablePlatformsForPrisma();
    const b = enrichablePlatformsForPrisma();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});
