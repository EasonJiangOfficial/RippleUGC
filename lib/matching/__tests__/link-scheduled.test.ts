/**
 * Tests for linkFromScheduledPosts — auto-linking PlatformPosts that came
 * from the same ScheduledPost (the user published one video to several
 * platforms via the app, so they are provably the same video).
 *
 * REGRESSION: this function used to require BOTH an Instagram AND a
 * TikTok post and dropped YouTube entirely — an IG+YouTube cross-post
 * would never be linked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface TargetSeed {
  connectedAccountId: string;
  platformPostId: string;
}
interface ScheduledSeed {
  id: string;
  videoId: string | null;
  targets: TargetSeed[];
}
interface PlatformPostSeed {
  id: string;
  connectedAccountId: string;
  platformPostId: string;
  platform: Platform;
  linkedGroupId: string | null;
  /**
   * Campaign of the post's account. Defaults to a shared
   * "campaign-default" so legacy tests keep grouping — posts only ever
   * group within ONE campaign.
   */
  campaignId?: string | null;
}

/** Resolve a seed's campaign: explicit null stays null; undefined → default. */
function campaignOf(p: PlatformPostSeed): string | null {
  return p.campaignId === undefined ? "campaign-default" : p.campaignId;
}

const store = vi.hoisted(() => ({
  userId: "user-1",
  scheduled: [] as ScheduledSeed[],
  platformPosts: [] as PlatformPostSeed[],
  createdGroups: [] as { userId: string; videoId: string | null; postIds: string[] }[],
  addedLinks: [] as { unifiedVideoId: string; platformPostId: string }[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    scheduledPost: {
      findMany: async () =>
        store.scheduled.map((s) => ({
          id: s.id,
          videoId: s.videoId,
          targets: s.targets.map((t) => ({
            connectedAccountId: t.connectedAccountId,
            platformPostId: t.platformPostId,
          })),
        })),
    },
    platformPost: {
      findMany: async ({ where }: any) => {
        // where.OR = [{ connectedAccountId, platformPostId }, ...]
        return store.platformPosts
          .filter((p) =>
            where.OR.some(
              (cond: any) =>
                cond.connectedAccountId === p.connectedAccountId &&
                cond.platformPostId === p.platformPostId,
            ),
          )
          .map((p) => ({
            id: p.id,
            connectedAccount: {
              platform: p.platform,
              campaignId: campaignOf(p),
            },
            unifiedVideoLink: p.linkedGroupId
              ? { unifiedVideoId: p.linkedGroupId }
              : null,
          }));
      },
    },
    unifiedVideo: {
      create: async ({ data }: any) => {
        const id = `uv-${++store.seq}`;
        store.createdGroups.push({
          userId: data.userId,
          videoId: data.videoId ?? null,
          postIds: data.links.create.map((l: any) => l.platformPostId),
        });
        return { id };
      },
    },
    unifiedVideoLink: {
      createMany: async ({ data }: any) => {
        for (const row of data) {
          store.addedLinks.push({
            unifiedVideoId: row.unifiedVideoId,
            platformPostId: row.platformPostId,
          });
        }
        return { count: data.length };
      },
    },
  };
  return { prisma };
});

import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";

function resetStore() {
  store.scheduled = [];
  store.platformPosts = [];
  store.createdGroups = [];
  store.addedLinks = [];
  store.seq = 0;
}

beforeEach(resetStore);

describe("linkFromScheduledPosts", () => {
  it("groups an IG + TikTok cross-post", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-ig", "pp-tt"]);
  });

  it("groups an IG + YouTube cross-post (no TikTok involved)", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-ig", "pp-yt"]);
  });

  it("groups a TikTok + YouTube cross-post", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-tt", "pp-yt"]);
  });

  it("groups all 3 platforms from a single 3-target scheduled post", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(3);
    expect(store.createdGroups[0].postIds.sort()).toEqual([
      "pp-ig",
      "pp-tt",
      "pp-yt",
    ]);
  });

  it("does NOT group a single-target scheduled post", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [{ connectedAccountId: "acc-ig", platformPostId: "ig-media" }],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("takes only one post per platform when a scheduled post has 2 same-platform targets", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig1", platformPostId: "ig-media-1" },
          { connectedAccountId: "acc-ig2", platformPostId: "ig-media-2" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig1", connectedAccountId: "acc-ig1", platformPostId: "ig-media-1", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-ig2", connectedAccountId: "acc-ig2", platformPostId: "ig-media-2", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    // Exactly 2 posts: one IG + the TikTok — never two Instagrams.
    expect(store.createdGroups[0].postIds).toHaveLength(2);
    expect(store.createdGroups[0].postIds).toContain("pp-tt");
    const igInGroup = ["pp-ig1", "pp-ig2"].filter((id) =>
      store.createdGroups[0].postIds.includes(id),
    );
    expect(igInGroup).toHaveLength(1);
  });

  it("adds an unlinked post to an existing group rather than creating a duplicate", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
        ],
      },
    ];
    // The IG post is already in group g-existing; YouTube is free.
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g-existing" },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(store.createdGroups).toHaveLength(0);
    expect(store.addedLinks).toEqual([
      { unifiedVideoId: "g-existing", platformPostId: "pp-yt" },
    ]);
  });

  it("does nothing when every post is already linked", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g1" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: "g1" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
    expect(store.addedLinks).toHaveLength(0);
  });
});

describe("linkFromScheduledPosts — same-campaign constraint", () => {
  it("groups an IG + TikTok cross-post from the SAME campaign", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: "camp-x" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: "camp-x" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
  });

  it("does NOT group posts whose accounts belong to DIFFERENT campaigns", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: "phrasly" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: "liftoff" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
  });

  it("does NOT group posts whose accounts have a null campaignId", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: null },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
  });
});
