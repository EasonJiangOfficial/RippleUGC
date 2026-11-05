/**
 * lib/org/video-group.ts — one video, however many platforms it went out on
 * (owner 2026-10-28: "each block should be data from all the different
 * platforms the video was posted on. It shouldn't be a block per platform").
 *
 * Pins the three edges, max-not-sum inside a clip AND across clips (owner
 * 2026-11-03: a video's figures are its best platform's, never the sum), the
 * "not reported" rule in the totals, and parity with the two groupings that already exist: pay's
 * connected components (lib/video-identity.ts) and the coach calendar's
 * `listDoneVideos` (lib/targets/daily-target.ts).
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { groupSameVideo, postedInWindow, type SameVideoInputRow } from "@/lib/org/video-group";
import { resolveVideoComponents } from "@/lib/video-identity";
import { listDoneVideos, type RipplePostRow, type SyncedVideoRow } from "@/lib/targets/daily-target";

const AT = new Date("2026-10-20T15:00:00.000Z");

function row(over: Partial<SameVideoInputRow> & { id: string }): SameVideoInputRow {
  return {
    platform: "INSTAGRAM",
    platformPostId: `ext-${over.id}`,
    permalinkUrl: null,
    connectedAccountId: `acc-${over.platform ?? "INSTAGRAM"}`,
    campaignId: "deal-1",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: AT,
    unifiedVideoId: null,
    scheduledPostId: null,
    ...over,
  };
}

describe("groupSameVideo", () => {
  it("keeps distinct Facebook watch videos on different accounts in separate groups", () => {
    const groups = groupSameVideo([
      row({ id: "fb-a", platform: "FACEBOOK", connectedAccountId: "account-a", permalinkUrl: "https://www.facebook.com/watch/?v=111", viewCount: 100 }),
      row({ id: "fb-b", platform: "FACEBOOK", connectedAccountId: "account-b", permalinkUrl: "https://www.facebook.com/watch/?v=222", viewCount: 200 }),
    ]);
    expect(groups.map((g) => g.memberIds)).toEqual([["fb-a"], ["fb-b"]]);
    expect(groups.map((g) => g.totals.views)).toEqual([100, 200]);
  });

  it.each([
    ["https://www.facebook.com/watch/?v=111", "https://m.facebook.com/video.php?v=111"],
    ["https://facebook.com/story.php?story_fbid=9&id=4", "https://m.facebook.com/permalink.php?id=4&story_fbid=9"],
  ])("groups Facebook rail aliases of the same clip: %s", (first, second) => {
    const groups = groupSameVideo([
      row({ id: "fb-a", platform: "FACEBOOK", connectedAccountId: "account-a", permalinkUrl: first, viewCount: 100 }),
      row({ id: "fb-b", platform: "FACEBOOK", connectedAccountId: "account-b", permalinkUrl: second, viewCount: 200 }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].memberIds).toEqual(["fb-a", "fb-b"]);
    expect(groups[0].clips).toHaveLength(1);
    expect(groups[0].totals.views).toBe(200);
  });

  it("IG + TT + YT legs of one Ripple post, no UnifiedVideo, are ONE video with best-platform totals", () => {
    const groups = groupSameVideo([
      row({ id: "ig", platform: "INSTAGRAM", viewCount: 100, likeCount: 10, commentCount: 1, shareCount: 3, savedCount: 5, scheduledPostId: "sp-1" }),
      row({ id: "tt", platform: "TIKTOK", viewCount: 1000, likeCount: 50, commentCount: 5, shareCount: 7, savedCount: 9, scheduledPostId: "sp-1", campaignId: "deal-tt" }),
      row({ id: "yt", platform: "YOUTUBE", viewCount: 400, likeCount: 20, commentCount: 2, shareCount: 11, savedCount: 13, scheduledPostId: "sp-1" }),
    ]);
    expect(groups).toHaveLength(1);
    const [g] = groups;
    expect(g.memberIds).toEqual(["ig", "tt", "yt"]);
    expect(g.platforms).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    expect(g.representative.id).toBe("tt");
    // The deal is the most-viewed copy's (the calendar's rule).
    expect(g.dealId).toBe("deal-tt");
    // Each count is the max over the platforms, never the sum.
    expect(g.totals).toEqual({
      views: 1000,
      likes: 50,
      comments: 5,
      // YouTube reports no shares: max(TT 7, IG 3); YT's 11 never counts.
      shares: 7,
      // YouTube and TikTok report no saves: IG 5 only.
      saves: 5,
      engagementRate: 55 / 1000,
    });
    expect(g.clips.map((c) => c.id)).toEqual(["ig", "tt", "yt"]);
  });

  it("a PARTNER + Post-for-Me rail pair of one reel is one clip: max, never sum", () => {
    const groups = groupSameVideo([
      row({ id: "pfm", connectedAccountId: "acc-pfm", permalinkUrl: "https://www.instagram.com/reel/DAbC123/", viewCount: 900, likeCount: 30 }),
      row({ id: "partner", connectedAccountId: "acc-partner", permalinkUrl: "https://instagram.com/p/DAbC123", viewCount: 0, unifiedVideoId: "uv-1" }),
      row({ id: "tt", platform: "TIKTOK", viewCount: 100, likeCount: 4, unifiedVideoId: "uv-1" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].memberIds).toEqual(["partner", "pfm", "tt"]);
    // Within the clip: max (900). Across clips: max(900, 100), never 1000.
    expect(groups[0].totals.views).toBe(900);
    expect(groups[0].totals.likes).toBe(30);
    expect(groups[0].clips.map((c) => c.id)).toEqual(["pfm", "tt"]);
    expect(groups[0].clipMemberIds).toEqual([["partner", "pfm"], ["tt"]]);
  });

  it("one platform post fetched by two providers is one clip (max, never sum)", () => {
    const groups = groupSameVideo([
      row({ id: "a", connectedAccountId: "acc-outstand", platformPostId: "1789", viewCount: 0 }),
      row({ id: "b", connectedAccountId: "acc-pfm", platformPostId: "1789", viewCount: 500 }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].totals.views).toBe(500);
    expect(groups[0].clips).toHaveLength(1);
  });

  it("an Instagram leg and its Facebook crosspost group through the scheduled post", () => {
    const groups = groupSameVideo([
      row({ id: "ig", viewCount: 300, scheduledPostId: "sp-9" }),
      row({ id: "fb", platform: "FACEBOOK", viewCount: 40, scheduledPostId: "sp-9" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].platforms).toEqual(["INSTAGRAM", "FACEBOOK"]);
    expect(groups[0].totals.views).toBe(300);
  });

  it("rows with no UGC deal still group through the scheduled edge", () => {
    const groups = groupSameVideo([
      row({ id: "ig", campaignId: null, viewCount: 5, scheduledPostId: "sp-2" }),
      row({ id: "tt", platform: "TIKTOK", campaignId: null, viewCount: 9, scheduledPostId: "sp-2" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].dealId).toBeNull();
  });

  it("rows with no shared edge stay apart (a manual unmatch is respected)", () => {
    const groups = groupSameVideo([
      row({ id: "ig", viewCount: 5 }),
      row({ id: "tt", platform: "TIKTOK", viewCount: 9 }),
    ]);
    expect(groups.map((g) => g.memberIds)).toEqual([["ig"], ["tt"]]);
  });

  it("a permalink that names no clip never joins rows", () => {
    const groups = groupSameVideo([
      row({ id: "a", platform: "TIKTOK", permalinkUrl: "https://www.tiktok.com/" }),
      row({ id: "b", platform: "TIKTOK", permalinkUrl: "https://www.tiktok.com/" }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it("owner's case: TikTok 505 + YouTube 662 is Views 662, Likes 11, Comments 1 (max, never 1,167)", () => {
    const [g] = groupSameVideo([
      row({ id: "tt", platform: "TIKTOK", viewCount: 505, likeCount: 11, commentCount: 1, unifiedVideoId: "uv" }),
      row({ id: "yt", platform: "YOUTUBE", viewCount: 662, likeCount: 4, commentCount: 0, unifiedVideoId: "uv" }),
    ]);
    expect(g.totals).toMatchObject({ views: 662, likes: 11, comments: 1, engagementRate: 12 / 662 });
    // The per-platform rows stay each platform's own numbers.
    expect(g.clips.map((c) => [c.platform, c.viewCount])).toEqual([["TIKTOK", 505], ["YOUTUBE", 662]]);
  });

  it("a single-platform video's totals are that copy's own numbers", () => {
    const [g] = groupSameVideo([
      row({ id: "ig", viewCount: 120, likeCount: 9, commentCount: 2, shareCount: 3, savedCount: 4 }),
    ]);
    expect(g.totals).toEqual({ views: 120, likes: 9, comments: 2, shares: 3, saves: 4, engagementRate: 11 / 120 });
  });

  it("shares and saves stay null when no copy's platform reports them, even cross-posted", () => {
    const [g] = groupSameVideo([
      row({ id: "yt", platform: "YOUTUBE", viewCount: 50, shareCount: 8, savedCount: 8, unifiedVideoId: "uv" }),
      row({ id: "yt2", platform: "YOUTUBE", viewCount: 70, shareCount: 9, savedCount: 9, unifiedVideoId: "uv", permalinkUrl: "https://youtube.com/shorts/abc" }),
    ]);
    expect(g.totals).toMatchObject({ views: 70, shares: null, saves: null });
  });

  it("a YouTube-only video reports no shares and no saves; 0 views gives no engagement rate", () => {
    const [g] = groupSameVideo([row({ id: "yt", platform: "YOUTUBE", shareCount: 0, savedCount: 0 })]);
    expect(g.totals).toMatchObject({ shares: null, saves: null, engagementRate: null });
  });

  it("the representative is the most-viewed clip, ties to the higher id; firstPostedAt is the earliest member", () => {
    const [g] = groupSameVideo([
      row({ id: "a", viewCount: 10, unifiedVideoId: "uv", postedAt: new Date("2026-10-02T00:00:00Z") }),
      row({ id: "b", platform: "TIKTOK", viewCount: 10, unifiedVideoId: "uv", postedAt: new Date("2026-10-01T00:00:00Z") }),
    ]);
    expect(g.representative.id).toBe("b");
    expect(g.firstPostedAt?.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(g.memberPostedAt).toHaveLength(2);
  });

  it("pay parity: with no clip duplicates the groups ARE resolveVideoComponents' components", () => {
    const rows = [
      row({ id: "p1", unifiedVideoId: "uv-a" }),
      row({ id: "p2", platform: "TIKTOK", unifiedVideoId: "uv-a", scheduledPostId: "sp-x" }),
      row({ id: "p3", platform: "YOUTUBE", scheduledPostId: "sp-x" }),
      row({ id: "p4", platform: "FACEBOOK", scheduledPostId: "sp-y" }),
      row({ id: "p5", platform: "TIKTOK", scheduledPostId: "sp-y" }),
      row({ id: "p6" }),
    ];
    const mine = groupSameVideo(rows).map((g) => g.memberIds.join(",")).sort();
    const pay = resolveVideoComponents(rows).map((c) => c.postIds.join(",")).sort();
    expect(mine).toEqual(pay);
    expect(mine).toEqual(["p1,p2,p3", "p4,p5", "p6"]);
  });

  it("calendar parity: one Ripple post with three legs is 1 group here and 1 entry in listDoneVideos", () => {
    const legs = [
      { id: "ig", platform: "INSTAGRAM", views: 100 },
      { id: "tt", platform: "TIKTOK", views: 700 },
      { id: "yt", platform: "YOUTUBE", views: 50 },
    ];
    const synced: SyncedVideoRow[] = legs.map((l) => ({
      id: l.id,
      platform: l.platform,
      platformPostId: `ext-${l.id}`,
      permalinkUrl: null,
      connectedAccountId: `acc-${l.id}`,
      viewCount: l.views,
      postedAt: AT,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      manualEarningsOverride: null,
      paymentPerVideoSnapshot: null,
      unifiedVideoLink: null,
      connectedAccount: { campaignId: "deal-1" },
    }));
    const ripple: RipplePostRow[] = [
      {
        campaignId: "deal-1",
        status: "PUBLISHED",
        scheduledAt: AT,
        targets: legs.map((l) => ({
          connectedAccountId: `acc-${l.id}`,
          platformPostId: `ext-${l.id}`,
          publishedAt: AT,
          platformPost: { id: l.id },
          facebookCrosspostPlatformPost: null,
        })),
      },
    ];
    const done = listDoneVideos(synced, ripple, new Date("2026-10-21T00:00:00Z"));
    expect(done).toHaveLength(1);
    const groups = groupSameVideo(
      legs.map((l) => row({ id: l.id, platform: l.platform, viewCount: l.views, scheduledPostId: "sp-1" })),
    );
    expect(groups).toHaveLength(1);
    // Same representative, so the same deal and date.
    expect(groups[0].representative.id).toBe(done[0].best?.id);
  });
});

describe("postedInWindow", () => {
  const g = { memberPostedAt: [new Date("2026-09-01T00:00:00Z"), new Date("2026-10-20T00:00:00Z")] };
  it("an open window keeps every video", () => {
    expect(postedInWindow({ memberPostedAt: [] }, {})).toBe(true);
  });
  it("any member inside the window keeps the video", () => {
    expect(postedInWindow(g, { gte: new Date("2026-10-15T00:00:00Z") })).toBe(true);
    expect(postedInWindow(g, { lte: new Date("2026-09-02T00:00:00Z") })).toBe(true);
  });
  it("no member inside drops it", () => {
    expect(
      postedInWindow(g, { gte: new Date("2026-09-10T00:00:00Z"), lte: new Date("2026-10-01T00:00:00Z") }),
    ).toBe(false);
  });
});
