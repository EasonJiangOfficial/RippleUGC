import { describe, it, expect } from "vitest";
import {
  rankInspirationVideos,
  selectFromTieredPools,
  hasScriptContent,
  scriptTextFromVideo,
  captionTextFromVideo,
  type RankableInspirationVideo,
} from "@/lib/ultra/rank-inspiration-videos";

const NOW = new Date("2026-07-06T12:00:00.000Z");

function video(
  over: Partial<RankableInspirationVideo> & { id: string },
): RankableInspirationVideo {
  return {
    caption: "Caption",
    transcript: "Transcript body",
    viewCount: 10_000,
    postedAt: new Date("2026-07-05T12:00:00.000Z"),
    ...over,
  };
}

describe("hasScriptContent", () => {
  it("accepts transcript or caption", () => {
    expect(hasScriptContent(video({ id: "a", transcript: "hi" }))).toBe(true);
    expect(hasScriptContent(video({ id: "b", transcript: null, caption: "cap" }))).toBe(true);
    expect(hasScriptContent(video({ id: "c", transcript: null, caption: null }))).toBe(false);
  });
});

describe("scriptTextFromVideo", () => {
  it("prefers transcript over caption", () => {
    expect(scriptTextFromVideo(video({ id: "a" }))).toBe("Transcript body");
    expect(
      scriptTextFromVideo(video({ id: "b", transcript: null, caption: "Only caption" })),
    ).toBe("Only caption");
  });
});

describe("captionTextFromVideo", () => {
  it("uses caption when present else script", () => {
    expect(captionTextFromVideo(video({ id: "a" }))).toBe("Caption");
    expect(
      captionTextFromVideo(video({ id: "b", caption: null, transcript: "Script only" })),
    ).toBe("Script only");
  });
});

describe("rankInspirationVideos", () => {
  it("excludes used ids and empty videos, ranks by trend score", () => {
    const hot = video({ id: "hot", viewCount: 500_000, postedAt: new Date("2026-07-06T10:00:00.000Z") });
    const cold = video({ id: "cold", viewCount: 100, postedAt: new Date("2026-06-01T12:00:00.000Z") });
    const empty = video({ id: "empty", transcript: null, caption: null });
    const used = video({ id: "used" });

    const ranked = rankInspirationVideos(
      [cold, empty, used, hot],
      new Set(["used"]),
      2,
      NOW,
    );

    expect(ranked.map((v) => v.id)).toEqual(["hot", "cold"]);
  });
});

describe("selectFromTieredPools — Ultra P1 durable viral pool cascade", () => {
  it("fills the deficit from tier 1 alone WITHOUT dipping into tier 2, even when tier 2 scores hotter", () => {
    // Tier priority must beat a cross-tier trendScore merge — the plan says
    // "keep the current order, append one tier", not "merge and re-rank".
    const tier1 = [video({ id: "t1-a", viewCount: 1_000, postedAt: new Date("2026-07-06T00:00:00.000Z") })];
    const tier2 = [video({ id: "t2-hot", viewCount: 10_000_000, postedAt: new Date("2026-07-06T11:00:00.000Z") })];

    const picks = selectFromTieredPools([tier1, tier2], new Set(), 1, NOW);

    expect(picks.map((v) => v.id)).toEqual(["t1-a"]);
  });

  it("cascades to tier 2 only for the REMAINING deficit once tier 1 is exhausted", () => {
    const tier1 = [video({ id: "t1-a" })];
    const tier2 = [
      video({ id: "t2-a", viewCount: 50_000 }),
      video({ id: "t2-b", viewCount: 5_000 }),
    ];

    const picks = selectFromTieredPools([tier1, tier2], new Set(), 3, NOW);

    // tier1's one video, then tier2's two — ranked within tier2 by trendScore.
    expect(picks.map((v) => v.id)).toEqual(["t1-a", "t2-a", "t2-b"]);
  });

  it("cascades all the way to tier 3 when tiers 1 and 2 together still can't fill the deficit", () => {
    const tier1 = [video({ id: "t1-a" })];
    const tier2 = [video({ id: "t2-a" })];
    const tier3 = [video({ id: "t3-a" }), video({ id: "t3-b" })];

    const picks = selectFromTieredPools([tier1, tier2, tier3], new Set(), 4, NOW);

    expect(picks.map((v) => v.id)).toEqual(["t1-a", "t2-a", "t3-a", "t3-b"]);
  });

  it("respects excludeIds across every tier (90-day dedupe applies globally, not per tier)", () => {
    const tier1 = [video({ id: "used-1" })];
    const tier2 = [video({ id: "used-2" })];
    const tier3 = [video({ id: "fresh-3" })];

    const picks = selectFromTieredPools(
      [tier1, tier2, tier3],
      new Set(["used-1", "used-2"]),
      2,
      NOW,
    );

    expect(picks.map((v) => v.id)).toEqual(["fresh-3"]);
  });

  it("never re-picks the SAME video id if it appears in more than one tier's raw list", () => {
    // e.g. a brand-fallback sibling campaign happens to link the same creator
    // as the primary campaign-linked tier.
    const shared = video({ id: "shared-video" });
    const tier1 = [shared];
    const tier2 = [shared, video({ id: "t2-only" })];

    const picks = selectFromTieredPools([tier1, tier2], new Set(), 2, NOW);

    expect(picks.map((v) => v.id)).toEqual(["shared-video", "t2-only"]);
  });

  it("returns [] for a non-positive limit without touching any tier", () => {
    const tier1 = [video({ id: "a" })];
    expect(selectFromTieredPools([tier1], new Set(), 0, NOW)).toEqual([]);
    expect(selectFromTieredPools([tier1], new Set(), -1, NOW)).toEqual([]);
  });

  it("returns [] when every tier is empty or fully excluded", () => {
    expect(selectFromTieredPools([[], []], new Set(), 3, NOW)).toEqual([]);
    const tier1 = [video({ id: "only" })];
    expect(selectFromTieredPools([tier1], new Set(["only"]), 3, NOW)).toEqual([]);
  });
});
