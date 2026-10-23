/**
 * Pure-policy tests for automatic enrichment — no Redis, no DB, no clock.
 *
 * These lock the two rules that cost money if they drift:
 *   1. a platform with no scraper/enricher is NEVER queued (YouTube), and
 *   2. the jobId bounds re-enqueues to ≤ 1 per video-set per UTC day.
 */
import { describe, it, expect } from "vitest";
import {
  ENRICHABLE_PLATFORMS,
  isEnrichablePlatform,
  planAutoEnrich,
  autoEnrichJobId,
  enrichableMatchesScrapable,
} from "@/lib/inspiration/auto-enrich-policy";
import { isScrapablePlatform } from "@/lib/platform-display";

const DAY = 24 * 60 * 60 * 1000;

describe("isEnrichablePlatform — never queue doomed work", () => {
  it("accepts the three platforms that have a working source", () => {
    expect(isEnrichablePlatform("INSTAGRAM")).toBe(true);
    expect(isEnrichablePlatform("TIKTOK")).toBe(true);
    // 2026-09-02: YouTube gained the Data API v3 source, so its rows now
    // acquire real captioned videos. Caption-only, like TikTok — the Data API
    // exposes no media file, so ASR is still never possible there.
    expect(isEnrichablePlatform("YOUTUBE")).toBe(true);
  });

  it("REJECTS FACEBOOK — also unscrapable", () => {
    expect(isEnrichablePlatform("FACEBOOK")).toBe(false);
  });

  it("is case-insensitive so a lowercase/mixed-case platform string is not silently rejected", () => {
    expect(isEnrichablePlatform("instagram")).toBe(true);
    expect(isEnrichablePlatform("TikTok")).toBe(true);
    expect(isEnrichablePlatform("youtube")).toBe(true);
    expect(isEnrichablePlatform("FaceBook")).toBe(false);
  });

  it("FAILS CLOSED on a missing/unknown platform — never spend on a row we can't classify", () => {
    expect(isEnrichablePlatform(null)).toBe(false);
    expect(isEnrichablePlatform(undefined)).toBe(false);
    expect(isEnrichablePlatform("")).toBe(false);
    expect(isEnrichablePlatform("SNAPCHAT")).toBe(false);
  });

  it("stays in lockstep with isScrapablePlatform — the source the NO SCRAPER badge renders from", () => {
    // Drift guard, not a tautology: the two predicates are separate functions
    // answering different questions. If a read-only enricher ever lands for a
    // non-scrapable platform, THIS test is the thing that forces a human
    // decision instead of the spend gate widening silently.
    for (const p of ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]) {
      expect(enrichableMatchesScrapable(p)).toBe(true);
      expect(isEnrichablePlatform(p)).toBe(isScrapablePlatform(p));
    }
  });

  it("exports the enrichable set explicitly", () => {
    expect([...ENRICHABLE_PLATFORMS]).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
    ]);
    expect([...ENRICHABLE_PLATFORMS]).not.toContain("FACEBOOK");
  });
});

describe("planAutoEnrich — the enqueue decision", () => {
  const base = {
    jobIdPrefix: "unit-enrich-c1",
    platform: "TIKTOK",
    now: new Date("2026-07-26T12:00:00.000Z"),
  };

  it("enqueues a brand-new batch", () => {
    const d = planAutoEnrich({ ...base, videoIds: ["v1", "v2"] });
    expect(d.enqueue).toBe(true);
    if (!d.enqueue) throw new Error("unreachable");
    expect(d.videoIds).toEqual(["v1", "v2"]);
    expect(d.jobId).toMatch(/^unit-enrich-c1-2026-07-26-[0-9a-f]{12}$/);
  });

  it("does NOT enqueue when nothing new was created — the common re-scrape no-op", () => {
    expect(planAutoEnrich({ ...base, videoIds: [] })).toEqual({
      enqueue: false,
      reason: "no-videos",
    });
  });

  it("drops empty-string ids rather than queueing a batch of garbage", () => {
    expect(planAutoEnrich({ ...base, videoIds: ["", ""] })).toEqual({
      enqueue: false,
      reason: "no-videos",
    });
  });

  it("does NOT enqueue for a no-source platform, and says which one", () => {
    const d = planAutoEnrich({ ...base, platform: "FACEBOOK", videoIds: ["v1"] });
    expect(d).toEqual({
      enqueue: false,
      reason: "platform-not-enrichable",
      platform: "FACEBOOK",
    });
  });

  it("does NOT enqueue a row the caller already knows is enriched or terminally dead", () => {
    expect(
      planAutoEnrich({ ...base, videoIds: ["v1"], alreadyResolved: true }),
    ).toEqual({ enqueue: false, reason: "already-resolved" });
  });

  it("reports 'no-videos' BEFORE 'platform-not-enrichable' so empty YouTube scrapes don't spam the platform log", () => {
    expect(
      planAutoEnrich({ ...base, platform: "YOUTUBE", videoIds: [] }),
    ).toEqual({ enqueue: false, reason: "no-videos" });
  });

  it("collapses duplicate ids so a double-counted row can't inflate the batch", () => {
    const d = planAutoEnrich({ ...base, videoIds: ["v1", "v1", "v2"] });
    if (!d.enqueue) throw new Error("expected enqueue");
    expect(d.videoIds).toEqual(["v1", "v2"]);
  });
});

describe("autoEnrichJobId — bounds re-enqueues to ≤1 per video-set per UTC day", () => {
  const t0 = new Date("2026-07-26T00:00:01.000Z");

  it("is stable for the same ids on the same UTC day (a repeat producer run collapses to ONE job)", () => {
    expect(autoEnrichJobId("p", ["a", "b"], t0)).toBe(
      autoEnrichJobId("p", ["a", "b"], new Date(t0.getTime() + 23 * 60 * 60 * 1000)),
    );
  });

  it("ignores discovery order — the same set found in a different order is still one job", () => {
    expect(autoEnrichJobId("p", ["b", "a"], t0)).toBe(
      autoEnrichJobId("p", ["a", "b"], t0),
    );
  });

  it("DIFFERS for a different set on the same day — a second same-day batch is NOT silently dropped", () => {
    // This is the exact bug the content hash exists to prevent: BullMQ treats
    // add() with an existing jobId as a silent no-op, so a date-only key would
    // discard the second batch of a creator scraped twice in one day.
    expect(autoEnrichJobId("p", ["a"], t0)).not.toBe(
      autoEnrichJobId("p", ["b"], t0),
    );
  });

  it("ROTATES across the UTC day boundary so a budget-deferred set is re-queueable tomorrow", () => {
    expect(autoEnrichJobId("p", ["a"], t0)).not.toBe(
      autoEnrichJobId("p", ["a"], new Date(t0.getTime() + DAY)),
    );
  });

  it("caps distinct job keys at ONE PER DAY over simulated time — a retry loop cannot become a storm", () => {
    // 500 producer calls spread over 3 UTC days for the SAME video set.
    // Redis only ever stores one job per distinct jobId, so the count of
    // DISTINCT ids is the real request volume.
    const ids: string[] = [];
    for (let i = 0; i < 500; i++) {
      const at = new Date(t0.getTime() + Math.floor((i / 500) * 3 * DAY));
      ids.push(autoEnrichJobId("prefix", ["v1", "v2"], at));
    }
    expect(ids).toHaveLength(500);
    expect(new Set(ids).size).toBe(3);
  });

  it("namespaces by prefix so two producers over the same ids don't collide", () => {
    expect(autoEnrichJobId("rotation-enrich-c1", ["a"], t0)).not.toBe(
      autoEnrichJobId("reference-enrich-TIKTOK-a", ["a"], t0),
    );
  });
});
