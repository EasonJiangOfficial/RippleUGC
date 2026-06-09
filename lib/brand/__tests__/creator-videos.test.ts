/**
 * Unit tests for the UnifiedVideo dedup shaping (lib/brand/creator-videos.ts).
 *
 * Focus:
 *   - a cross-platform group (same unifiedVideoId) collapses to ONE video
 *   - the best (most-viewed) platform represents views/thumbnail/postedAt
 *   - engagement sums across the WHOLE group
 *   - standalone posts (no unifiedVideoId) stand alone
 *   - newest-first ordering
 *   - empty input
 */
import { describe, it, expect } from "vitest";
import { dedupVideos, type RawPlatformPost } from "@/lib/brand/creator-videos";

function row(over: Partial<RawPlatformPost> = {}): RawPlatformPost {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    mediaUrl: null,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    unifiedVideoId: null,
    ...over,
  };
}

describe("dedupVideos", () => {
  it("collapses a cross-platform group into ONE deduped video on the best platform", () => {
    const out = dedupVideos([
      row({
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 2000,
        likeCount: 50,
        commentCount: 5,
        mediaUrl: "ig.jpg",
        unifiedVideoId: "uv-1",
      }),
      row({
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 8000, // best
        likeCount: 200,
        commentCount: 20,
        mediaUrl: "tt.jpg",
        unifiedVideoId: "uv-1",
      }),
    ]);

    expect(out).toHaveLength(1);
    const v = out[0];
    expect(v.videoId).toBe("uv-1");
    expect(v.unifiedVideoId).toBe("uv-1");
    // Best platform (TikTok) drives the representative fields.
    expect(v.platform).toBe("TIKTOK");
    expect(v.views).toBe(8000);
    expect(v.thumbnail).toBe("tt.jpg");
    // Engagement sums across BOTH platforms: 50+5 + 200+20 = 275.
    expect(v.engagement).toBe(275);
    // Both platforms listed, best-first.
    expect(v.platforms).toEqual(["TIKTOK", "INSTAGRAM"]);
  });

  it("keeps standalone posts (no unifiedVideoId) separate", () => {
    const out = dedupVideos([
      row({ id: "a", viewCount: 100, postedAt: new Date("2026-05-02T00:00:00Z") }),
      row({ id: "b", viewCount: 200, postedAt: new Date("2026-05-01T00:00:00Z") }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((v) => v.videoId)).toEqual(["a", "b"]); // newest first
  });

  it("sums engagement from like/comment/share/saved", () => {
    const out = dedupVideos([
      row({ id: "x", likeCount: 1, commentCount: 2, shareCount: 3, savedCount: 4 }),
    ]);
    expect(out[0].engagement).toBe(10);
  });

  it("orders deduped videos newest-first by best-platform postedAt", () => {
    const out = dedupVideos([
      row({ id: "old", postedAt: new Date("2026-01-01T00:00:00Z") }),
      row({ id: "new", postedAt: new Date("2026-06-01T00:00:00Z") }),
      row({ id: "mid", postedAt: new Date("2026-03-01T00:00:00Z") }),
    ]);
    expect(out.map((v) => v.videoId)).toEqual(["new", "mid", "old"]);
  });

  it("returns [] for empty input", () => {
    expect(dedupVideos([])).toEqual([]);
  });
});
