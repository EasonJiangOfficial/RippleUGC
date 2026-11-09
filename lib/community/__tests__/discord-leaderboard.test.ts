import { describe, expect, it } from "vitest";
import {
  buildLeaderboardEmbed,
  getLeaderboardSlot,
  rankLeaderboardPosts,
  type LeaderboardPostRow,
} from "../discord-leaderboard";

function post(id: string, overrides: Partial<LeaderboardPostRow> = {}): LeaderboardPostRow {
  return {
    id,
    platform: "INSTAGRAM",
    platformPostId: id,
    permalinkUrl: `https://www.instagram.com/reel/${id}/?tracking=private`,
    connectedAccountId: "account",
    connectedAccount: {
      userId: "creator",
      username: "artist",
      campaignId: "deal",
      user: { name: "Artist" },
    },
    viewCount: 20,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: new Date("2026-11-05"),
    unifiedVideoLink: null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    ...overrides,
  };
}

describe("Coaching Discord leaderboard", () => {
  it("ranks by best platform per distinct video and preserves its Instagram link", () => {
    const video = { unifiedVideoId: "shared-video" };
    const ig = post("ig-post", { unifiedVideoLink: video });
    const tt = post("tt-post", {
      platform: "TIKTOK",
      permalinkUrl: "https://www.tiktok.com/@artist/video/123",
      viewCount: 300,
      unifiedVideoLink: video,
    });
    const other = post("other", {
      viewCount: 295,
      connectedAccount: { ...ig.connectedAccount, userId: "other", user: { name: "Other" } },
    });
    const rows = rankLeaderboardPosts([other, tt, ig, post("second", { viewCount: 12 })]);
    expect(rows).toMatchObject([
      { name: "Artist", views: 312, posts: 2, instagramUrl: "https://www.instagram.com/reel/ig-post/" },
      { name: "Other", views: 295, posts: 1 },
    ]);
    const embed = buildLeaderboardEmbed("Teamily", rows, new Date("2026-11-09T16:00:00Z"));
    expect(embed.title).toContain("Last 30 days");
    expect(embed.fields?.[0]).toMatchObject({
      name: "#1 Artist",
      value: "312 views · 2 posts · [Instagram post](https://www.instagram.com/reel/ig-post/)",
    });
  });

  it("bounds the embed and never links to untrusted hosts or fabricates missing posts", () => {
    const rows = rankLeaderboardPosts(
      Array.from({ length: 12 }, (_, i) =>
        post(`ig${i}`, {
          connectedAccount: {
            ...post("fixture").connectedAccount,
            userId: `user-${i}`,
            user: { name: "**@everyone**\n".repeat(40) },
          },
          permalinkUrl: "https://www.instagram.com.evil.test/reel/ig/",
        }),
      ),
    );
    const embed = buildLeaderboardEmbed("x".repeat(500), rows, new Date("2026-11-09T16:00:00Z"));
    expect(embed.fields).toHaveLength(10);
    expect(embed.title!.length).toBeLessThanOrEqual(256);
    expect(JSON.stringify(embed)).not.toContain("evil.test");
    expect(JSON.stringify(embed)).not.toContain("@everyone");
    expect(buildLeaderboardEmbed("Empty", [], new Date()).description).toContain("No");
  });

  it("uses a real public handle for the image fallback, never internal account IDs", () => {
    const base = post("sample");
    const rows = rankLeaderboardPosts([
      post("1", { connectedAccount: { ...base.connectedAccount, username: "spc_AbC123456789" } }),
      post("2", { connectedAccount: { ...base.connectedAccount, username: "123456", platformUserId: "123456" } }),
      post("3", { connectedAccount: { ...base.connectedAccount, username: "@real_artist" } }),
    ]);
    expect(rows[0].imageHandle).toBe("real_artist");
  });

  it("uses a stable UTC slot every day, including same-day catch-up", () => {
    const slot = new Date("2026-11-09T16:00:00Z");
    expect(getLeaderboardSlot(new Date("2026-11-09T15:59:59Z"))).toBeNull();
    expect(getLeaderboardSlot(new Date("2026-11-09T16:14:59Z"))).toEqual(slot);
    expect(getLeaderboardSlot(new Date("2026-11-09T23:59:59Z"))).toEqual(slot);
    expect(getLeaderboardSlot(new Date("2026-11-10T00:00:00Z"))).toBeNull();
    expect(getLeaderboardSlot(new Date("2026-11-10T16:00:00Z"))).toEqual(
      new Date("2026-11-10T16:00:00Z"),
    );
  });
});
