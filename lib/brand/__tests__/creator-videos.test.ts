/**
 * Unit tests for the UnifiedVideo dedup shaping (lib/brand/creator-videos.ts).
 *
 * Focus:
 *   - a cross-platform group (same unifiedVideoId) collapses to ONE video
 *   - the best (most-viewed) platform represents views/thumbnail/postedAt
 *   - engagement takes each count's best platform, never the group sum
 *   - standalone posts (no unifiedVideoId) stand alone
 *   - newest-first ordering
 *   - empty input
 */
import { describe, it, expect } from "vitest";
import {
  dedupVideos,
  representativeDateInRange,
  type RawPlatformPost,
} from "@/lib/brand/creator-videos";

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
    // Thumbnail routes through the self-heal /api/thumbnail proxy, keyed by the
    // best platform's PlatformPost id — never the raw expiring CDN URL.
    expect(v.thumbnail).toBe(
      "/api/thumbnail?id=pp-tt&type=PLATFORM_POST",
    );
    // Engagement is each count's best platform: max likes 200 + max comments 20.
    expect(v.engagement).toBe(220);
    // Both platforms listed, best-first.
    expect(v.platforms).toEqual(["TIKTOK", "INSTAGRAM"]);
    // Every member's postedAt is retained for the date-range logic.
    expect(v.members).toHaveLength(2);
  });

  it("505/662 cross-post: engagement is max per count (11 + 1), not the 16 sum", () => {
    const out = dedupVideos([
      row({ id: "tt", platform: "TIKTOK", viewCount: 505, likeCount: 11, commentCount: 1, unifiedVideoId: "uv-2" }),
      row({ id: "yt", platform: "YOUTUBE", viewCount: 662, likeCount: 4, commentCount: 0, unifiedVideoId: "uv-2" }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].views).toBe(662);
    expect(out[0].engagement).toBe(12);
  });

  it("a YouTube copy's shares / saves never win: only reporting platforms count", () => {
    const out = dedupVideos([
      row({ id: "tt", platform: "TIKTOK", viewCount: 505, shareCount: 2, savedCount: 9, unifiedVideoId: "uv-3" }),
      row({ id: "yt", platform: "YOUTUBE", viewCount: 662, shareCount: 50, savedCount: 50, unifiedVideoId: "uv-3" }),
    ]);
    // Shares: TikTok's 2 (YouTube reports none). Saves: nobody reports -> 0.
    expect(out[0].engagement).toBe(2);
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
      // Instagram reports all four counts (TikTok reports no saves).
      row({ id: "x", platform: "INSTAGRAM", likeCount: 1, commentCount: 2, shareCount: 3, savedCount: 4 }),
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

  it("records EVERY member's postedAt (incl. cross-UTC-day cross-posts)", () => {
    const igDate = new Date("2026-05-01T23:30:00Z"); // 05-01 UTC
    const ttDate = new Date("2026-05-02T00:30:00Z"); // 05-02 UTC, best-viewed
    const out = dedupVideos([
      row({ id: "ig", platform: "INSTAGRAM", viewCount: 10, postedAt: igDate, unifiedVideoId: "uv-1" }),
      row({ id: "tt", platform: "TIKTOK", viewCount: 99, postedAt: ttDate, unifiedVideoId: "uv-1" }),
    ]);
    expect(out).toHaveLength(1);
    // Canonical postedAt is the best-viewed platform's (TikTok, 05-02).
    expect(out[0].postedAt).toEqual(ttDate);
    // Members carry BOTH days so the range logic can find the in-range one.
    expect(out[0].members.map((d) => d.toISOString()).sort()).toEqual(
      [igDate.toISOString(), ttDate.toISOString()].sort(),
    );
  });
});

describe("representativeDateInRange", () => {
  const start = new Date("2026-05-01T00:00:00.000Z");
  const end = new Date("2026-05-01T23:59:59.999Z");

  function video(canonical: string, members: string[]) {
    return {
      postedAt: new Date(canonical),
      members: members.map((m) => new Date(m)),
    };
  }

  it("returns the canonical date when the best-viewed platform is in range", () => {
    const v = video("2026-05-01T08:00:00Z", [
      "2026-05-01T08:00:00Z",
      "2026-05-01T20:00:00Z",
    ]);
    expect(representativeDateInRange(v, start, end)?.toISOString()).toBe(
      "2026-05-01T08:00:00.000Z",
    );
  });

  it("falls back to an IN-RANGE member when the best-viewed platform is OUTSIDE the range", () => {
    // Best-viewed (canonical) landed on 05-02; another platform on 05-01.
    const v = video("2026-05-02T00:30:00Z", [
      "2026-05-02T00:30:00Z", // best-viewed, out of the 05-01 range
      "2026-05-01T23:30:00Z", // other platform, IN the 05-01 range
    ]);
    // The video must NOT be dropped — it counts on the in-range member's day.
    expect(representativeDateInRange(v, start, end)?.toISOString()).toBe(
      "2026-05-01T23:30:00.000Z",
    );
  });

  it("picks the EARLIEST in-range member when several are in range", () => {
    const v = video("2026-06-01T00:00:00Z", [
      "2026-06-01T00:00:00Z", // out
      "2026-05-01T18:00:00Z", // in
      "2026-05-01T06:00:00Z", // in, earliest
    ]);
    expect(representativeDateInRange(v, start, end)?.toISOString()).toBe(
      "2026-05-01T06:00:00.000Z",
    );
  });

  it("returns null when NO member is in range (video is genuinely out of window)", () => {
    const v = video("2026-06-01T00:00:00Z", [
      "2026-06-01T00:00:00Z",
      "2026-06-02T00:00:00Z",
    ]);
    expect(representativeDateInRange(v, start, end)).toBeNull();
  });

  it("respects inclusive boundaries (00:00:00.000 start, 23:59:59.999 end)", () => {
    const v = video("2026-05-01T00:00:00.000Z", ["2026-05-01T00:00:00.000Z"]);
    expect(representativeDateInRange(v, start, end)).not.toBeNull();
    const edge = video("2026-05-01T23:59:59.999Z", ["2026-05-01T23:59:59.999Z"]);
    expect(representativeDateInRange(edge, start, end)).not.toBeNull();
  });
});
