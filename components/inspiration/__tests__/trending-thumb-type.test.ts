// @vitest-environment jsdom
/**
 * Pins the trending-thumbnail fix: the "Trending Now" feed pads with
 * PublicCreatorVideos when the TrendVideo corpus is thin, and the self-healing
 * thumbnail endpoint resolves an id against the model named by `type`. The
 * component previously HARDCODED type="TREND_VIDEO" for every row, so padded
 * PublicCreatorVideo ids 404'd into blank tiles — total once trend ingest went
 * stale and the feed was mostly padded. trendingThumbType maps each row to its
 * own model so the right table is queried.
 */
import { describe, it, expect } from "vitest";
import { trendingThumbType } from "@/components/inspiration/TrendingNowSection";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";

describe("trendingThumbType", () => {
  it("maps a real TrendVideo row to TREND_VIDEO", () => {
    expect(trendingThumbType("TREND_VIDEO")).toBe("TREND_VIDEO");
  });

  it("maps a padded PublicCreatorVideo row to PUBLIC_CREATOR_VIDEO (the fix)", () => {
    expect(trendingThumbType("PUBLIC_CREATOR")).toBe("PUBLIC_CREATOR_VIDEO");
  });
});

describe("trending thumbnail URL resolves to the row's own model", () => {
  it("a padded PCV row builds /api/thumbnail with type=PUBLIC_CREATOR_VIDEO, not TREND_VIDEO", () => {
    const url = selfHealingThumbUrl(
      "pcv-123",
      trendingThumbType("PUBLIC_CREATOR"),
      "https://cdn/x.jpg",
    );
    expect(url).toBe("/api/thumbnail?id=pcv-123&type=PUBLIC_CREATOR_VIDEO");
    // The bug was this resolving as type=TREND_VIDEO (404 → blank).
    expect(url).not.toContain("type=TREND_VIDEO");
  });

  it("a real trend row still resolves as TREND_VIDEO", () => {
    const url = selfHealingThumbUrl(
      "tv-9",
      trendingThumbType("TREND_VIDEO"),
      "https://cdn/y.jpg",
    );
    expect(url).toBe("/api/thumbnail?id=tv-9&type=TREND_VIDEO");
  });
});
