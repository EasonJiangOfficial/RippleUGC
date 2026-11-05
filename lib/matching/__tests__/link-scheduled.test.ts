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

// FACEBOOK: the scheduled-post linker is deliberately platform-agnostic —
// Ripple-published Facebook legs of a publish ARE grouped (same video → one
// UnifiedVideo, views sum). The dedicated FACEBOOK tests below pin PR #278's
// documented decision.
type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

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
  facebookCrosspostTargetId?: string;
  /**
   * Campaign of the post's account. Defaults to a shared
   * "campaign-default" so legacy tests keep grouping — posts only ever
   * group within ONE campaign.
   */
  campaignId?: string | null;
  /** Brand-lock money-safety flags (F3). Default: clean/unlocked. */
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
  markedIrrelevantAt?: Date | null;
  excludeFromEarnings?: boolean;
}

/** Resolve a seed's campaign: explicit null stays null; undefined → default. */
function campaignOf(p: PlatformPostSeed): string | null {
  return p.campaignId === undefined ? "campaign-default" : p.campaignId;
}

/** Brand-lock flags of a seed (F3). Defaults clean/unlocked. */
function brandFlagsOf(p: PlatformPostSeed): {
  manualEarningsOverride: number | null;
  overrideSource: string | null;
  markedIrrelevantAt: Date | null;
  excludeFromEarnings: boolean;
} {
  return {
    manualEarningsOverride: p.manualEarningsOverride ?? null,
    overrideSource: p.overrideSource ?? null,
    markedIrrelevantAt: p.markedIrrelevantAt ?? null,
    excludeFromEarnings: p.excludeFromEarnings ?? false,
  };
}

// The linker now resolves PlatformPosts by PlatformPost.scheduledPostTargetId
// (not the platformPostId string). Synthesize a stable target id from
// (connectedAccountId, platformPostId) so the existing fixtures — which link
// a post to its target by those two fields — keep working without edits.
const synthTid = vi.hoisted(
  () => (connectedAccountId: string, platformPostId: string): string =>
    `tgt:${connectedAccountId}:${platformPostId}`,
);

const store = vi.hoisted(() => ({
  userId: "user-1",
  scheduled: [] as ScheduledSeed[],
  platformPosts: [] as PlatformPostSeed[],
  exclusions: [] as { platformPostIdA: string; platformPostIdB: string }[],
  /** Links of existing groups, keyed for the unifiedVideoLink.findMany mock. */
  existingLinks: [] as { unifiedVideoId: string; platformPostId: string }[],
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
          // Linker selects only the target id now; resolve posts via
          // PlatformPost.scheduledPostTargetId (synthesized from the seed).
          targets: s.targets.map((t) => ({
            id: synthTid(t.connectedAccountId, t.platformPostId),
          })),
        })),
    },
    platformPost: {
      findMany: async ({ where }: any) => {
        // Query B (F3): existing group's member brand-lock flags —
        // where.unifiedVideoLink.unifiedVideoId. Return each current member's
        // flags so the add-to-existing-group guard can veto unsafe adds.
        if (where.unifiedVideoLink?.unifiedVideoId) {
          const gid = where.unifiedVideoLink.unifiedVideoId;
          return store.platformPosts
            .filter((p) => p.linkedGroupId === gid)
            .map((p) => ({
              ...brandFlagsOf(p),
              // deal-rule.ts: the add path checks the members' deals too.
              connectedAccount: { campaignId: campaignOf(p) },
            }));
        }
        // Query A: scheduled-target resolution —
        // where.scheduledPostTargetId.in = [synthTid, ...]
        const wantIds = new Set<string>(where.scheduledPostTargetId?.in ?? where.OR?.flatMap((clause: { scheduledPostTargetId?: { in: string[] }; facebookCrosspostTargetId?: { in: string[] } }) => clause.scheduledPostTargetId?.in ?? clause.facebookCrosspostTargetId?.in ?? []) ?? []);
        return store.platformPosts
          .filter((p) => wantIds.has(p.facebookCrosspostTargetId ?? synthTid(p.connectedAccountId, p.platformPostId)))
          .map((p) => ({
            id: p.id,
            connectedAccount: {
              platform: p.platform,
              campaignId: campaignOf(p),
            },
            unifiedVideoLink: p.linkedGroupId
              ? { unifiedVideoId: p.linkedGroupId }
              : null,
            // Money-safety (F3): carry brand-lock flags on each resolved post.
            ...brandFlagsOf(p),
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
    matchExclusion: {
      findMany: async () =>
        store.exclusions.map((e) => ({
          platformPostIdA: e.platformPostIdA,
          platformPostIdB: e.platformPostIdB,
        })),
    },
    unifiedVideoLink: {
      // groupHasExclusion()-style lookup: members of an existing group.
      findMany: async ({ where }: any) =>
        store.existingLinks
          .filter((l) => l.unifiedVideoId === where.unifiedVideoId)
          .map((l) => ({ platformPostId: l.platformPostId })),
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
  store.exclusions = [];
  store.existingLinks = [];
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

  // ── FACEBOOK — a full matchable platform ──
  // Legs of the SAME Ripple publish are provably the same video, so Facebook
  // legs group like any platform (one UnifiedVideo, views sum) — and FB is
  // now ALSO accepted by the manual-match APIs (4-platform groups). These
  // tests pin that the linker neither crashes on nor silently drops FACEBOOK
  // posts.

  it("groups an IG + Facebook cross-post from one scheduled post", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-fb", platformPostId: "fb-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-fb", connectedAccountId: "acc-fb", platformPostId: "fb-media", platform: "FACEBOOK", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-fb", "pp-ig"]);
  });

  it("groups an exact Facebook cross-post relation with its single Instagram target", async () => {
    const targetId = synthTid("acc-ig", "ig-media");
    store.scheduled = [{ id: "sp1", videoId: "v1", targets: [{ connectedAccountId: "acc-ig", platformPostId: "ig-media" }] }];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-fb", connectedAccountId: "acc-ig", platformPostId: "fb-media", platform: "FACEBOOK", linkedGroupId: null, facebookCrosspostTargetId: targetId },
    ];
    const result = await linkFromScheduledPosts(store.userId);
    expect(result).toMatchObject({ groupsCreated: 1, linksCreated: 2 });
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-fb", "pp-ig"]);
  });

  it("groups all 4 legs of a 4-platform publish into ONE group (FB included)", async () => {
    // A single Ripple publish to IG+TT+YT+FB produces one 4-link group —
    // the linker's one-per-platform dedupe bounds the group at one post per
    // DISTINCT platform, and with FACEBOOK in the enum that is 4. This now
    // matches the manual-match invariant too (max 4, one per platform).
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
          { connectedAccountId: "acc-fb", platformPostId: "fb-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
      { id: "pp-fb", connectedAccountId: "acc-fb", platformPostId: "fb-media", platform: "FACEBOOK", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(4);
    expect(store.createdGroups[0].postIds.sort()).toEqual([
      "pp-fb",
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

describe("linkFromScheduledPosts — manual-unmatch exclusions", () => {
  it("does NOT re-create a new group for a pair the user manually unmatched", async () => {
    // The pair came from the same ScheduledPost, but the user unmatched it.
    // A later scheduled-link pass must respect that — no group is recreated.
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
    store.exclusions = [{ platformPostIdA: "pp-ig", platformPostIdB: "pp-tt" }];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("excludes only the unmatched pair in a 3-platform scheduled post, keeping the rest", async () => {
    // IG↔TT was unmatched. YT still matches both — but a new group must not
    // co-group IG and TT. The largest exclusion-free subset is a 2-post
    // group: {IG, YT} or {TT, YT}, never the IG/TT pair together.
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
    store.exclusions = [{ platformPostIdA: "pp-ig", platformPostIdB: "pp-tt" }];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    const grouped = store.createdGroups[0].postIds;
    expect(grouped).toContain("pp-yt");
    expect(grouped).toHaveLength(2);
    // IG and TT are never co-grouped.
    expect(grouped.includes("pp-ig") && grouped.includes("pp-tt")).toBe(false);
  });

  it("picks the optimal exclusion-free subset for chained exclusions {A,B} + {B,C}", async () => {
    // IG↔TT and TT↔YT are both unmatched, but IG↔YT is fine. A naive greedy
    // pass in the wrong order would keep only TT and discard the valid
    // {IG, YT} pair. The exhaustive subset search must keep {IG, YT}.
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
        ],
      },
    ];
    // TT is listed first so a left-to-right greedy pass would lock onto it.
    store.platformPosts = [
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];
    store.exclusions = [
      { platformPostIdA: "pp-ig", platformPostIdB: "pp-tt" },
      { platformPostIdA: "pp-tt", platformPostIdB: "pp-yt" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-ig", "pp-yt"]);
  });

  it("does NOT add two mutually-unmatched posts into the same existing group", async () => {
    // g-existing holds pp-c. pp-a and pp-b are both free and from the same
    // scheduled post, but the user unmatched pp-a from pp-b. Only one of
    // them may join g-existing — the excluded pair must never co-group.
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-a", platformPostId: "a-media" },
          { connectedAccountId: "acc-b", platformPostId: "b-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-a", connectedAccountId: "acc-a", platformPostId: "a-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-b", connectedAccountId: "acc-b", platformPostId: "b-media", platform: "TIKTOK", linkedGroupId: null },
    ];
    // A 3rd, already-grouped post forces the existing-group branch.
    store.scheduled[0].targets.push({ connectedAccountId: "acc-c", platformPostId: "c-media" });
    store.platformPosts.push({ id: "pp-c", connectedAccountId: "acc-c", platformPostId: "c-media", platform: "YOUTUBE", linkedGroupId: "g-existing" });
    store.existingLinks = [{ unifiedVideoId: "g-existing", platformPostId: "pp-c" }];
    store.exclusions = [{ platformPostIdA: "pp-a", platformPostIdB: "pp-b" }];

    const result = await linkFromScheduledPosts(store.userId);
    // Only ONE of pp-a / pp-b joins — never both.
    expect(result.linksCreated).toBe(1);
    expect(store.addedLinks).toHaveLength(1);
    expect(["pp-a", "pp-b"]).toContain(store.addedLinks[0].platformPostId);
  });

  it("does NOT add an unlinked post to an existing group it was unmatched from", async () => {
    // pp-ig is in g-existing; pp-yt is free and from the same scheduled post,
    // but the user manually unmatched pp-yt from pp-ig. It must not re-join.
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g-existing" },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];
    store.existingLinks = [
      { unifiedVideoId: "g-existing", platformPostId: "pp-ig" },
    ];
    store.exclusions = [{ platformPostIdA: "pp-ig", platformPostIdB: "pp-yt" }];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.linksCreated).toBe(0);
    expect(store.addedLinks).toHaveLength(0);
  });

  it("largestExclusionFreeSubset tie-break is deterministic regardless of DB row order", async () => {
    // With a single exclusion {pp-b, pp-c}, the two size-2 exclusion-free
    // subsets {pp-a,pp-b} and {pp-a,pp-c} tie. The chosen subset must be the
    // SAME no matter what order Postgres returns the rows in — the fix sorts
    // by post id before subset enumeration, so {pp-a,pp-b} always wins
    // ("pp-a" < "pp-b" < "pp-c").
    const buildPosts = (order: PlatformPostSeed[]) => order;
    const exclusion = [
      { platformPostIdA: "pp-b", platformPostIdB: "pp-c" },
    ];
    const ppA: PlatformPostSeed = { id: "pp-a", connectedAccountId: "acc-a", platformPostId: "a-media", platform: "INSTAGRAM", linkedGroupId: null };
    const ppB: PlatformPostSeed = { id: "pp-b", connectedAccountId: "acc-b", platformPostId: "b-media", platform: "TIKTOK", linkedGroupId: null };
    const ppC: PlatformPostSeed = { id: "pp-c", connectedAccountId: "acc-c", platformPostId: "c-media", platform: "YOUTUBE", linkedGroupId: null };
    const targets = [
      { connectedAccountId: "acc-a", platformPostId: "a-media" },
      { connectedAccountId: "acc-b", platformPostId: "b-media" },
      { connectedAccountId: "acc-c", platformPostId: "c-media" },
    ];

    const results: string[][] = [];
    for (const order of [
      [ppA, ppB, ppC],
      [ppC, ppB, ppA],
      [ppB, ppC, ppA],
    ]) {
      resetStore();
      store.scheduled = [{ id: "sp1", videoId: "v1", targets }];
      store.platformPosts = buildPosts(order);
      store.exclusions = exclusion;
      const result = await linkFromScheduledPosts(store.userId);
      expect(result.groupsCreated).toBe(1);
      results.push(store.createdGroups[0].postIds.sort());
    }
    // Every permutation produced the SAME 2-post group.
    expect(results[0]).toEqual(["pp-a", "pp-b"]);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  it("largestExclusionFreeSubset returns a single post (no group) when ALL pairs are excluded", async () => {
    // Every pair of the 3-post scheduled cohort is manually unmatched. No
    // exclusion-free subset of size ≥2 exists → no group is created.
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-a", platformPostId: "a-media" },
          { connectedAccountId: "acc-b", platformPostId: "b-media" },
          { connectedAccountId: "acc-c", platformPostId: "c-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-a", connectedAccountId: "acc-a", platformPostId: "a-media", platform: "INSTAGRAM", linkedGroupId: null },
      { id: "pp-b", connectedAccountId: "acc-b", platformPostId: "b-media", platform: "TIKTOK", linkedGroupId: null },
      { id: "pp-c", connectedAccountId: "acc-c", platformPostId: "c-media", platform: "YOUTUBE", linkedGroupId: null },
    ];
    store.exclusions = [
      { platformPostIdA: "pp-a", platformPostIdB: "pp-b" },
      { platformPostIdA: "pp-a", platformPostIdB: "pp-c" },
      { platformPostIdA: "pp-b", platformPostIdB: "pp-c" },
    ];
    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(store.createdGroups).toHaveLength(0);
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

  it("GROUPS legs whose accounts are ALL on no deal (the no-deal bucket)", async () => {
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
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-ig", "pp-tt"]);
  });

  it("does NOT group a deal leg with a no-deal leg", async () => {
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
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
  });

  it("deal legs and no-deal legs each form their OWN group, whatever the row order", async () => {
    // Each bucket is its own video group; the deal never loses its legs.
    for (const order of ["null-first", "deal-first"] as const) {
      resetStore();
      store.scheduled = [
        {
          id: "sp1",
          videoId: "v1",
          targets: [
            { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
            { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
            { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
            { connectedAccountId: "acc-fb", platformPostId: "fb-media" },
          ],
        },
      ];
      const nullLegs = [
        { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE" as const, linkedGroupId: null, campaignId: null },
        { id: "pp-fb", connectedAccountId: "acc-fb", platformPostId: "fb-media", platform: "FACEBOOK" as const, linkedGroupId: null, campaignId: null },
      ];
      const dealLegs = [
        { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM" as const, linkedGroupId: null, campaignId: "camp-x" },
        { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK" as const, linkedGroupId: null, campaignId: "camp-x" },
      ];
      store.platformPosts = order === "null-first" ? [...nullLegs, ...dealLegs] : [...dealLegs, ...nullLegs];

      const result = await linkFromScheduledPosts(store.userId);
      expect(result.groupsCreated).toBe(2);
      expect(store.createdGroups.map((g) => g.postIds.sort()).sort()).toEqual([
        ["pp-fb", "pp-yt"],
        ["pp-ig", "pp-tt"],
      ]);
    }
  });

  it("a bucket with ONE leg forms no group; the 2-leg bucket still does", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: "camp-x" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: null },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null, campaignId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-tt", "pp-yt"]);
  });

  it("legs on two deals + no deal: each bucket groups on its own; 1-leg buckets form none", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
          { connectedAccountId: "acc-fb", platformPostId: "fb-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null, campaignId: "camp-b" },
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: "camp-a" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: "camp-a" },
      { id: "pp-fb", connectedAccountId: "acc-fb", platformPostId: "fb-media", platform: "FACEBOOK", linkedGroupId: null, campaignId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-ig", "pp-tt"]);
  });

  it("two deals with 2 legs each form TWO groups, whatever the row order", async () => {
    for (const order of ["b-first", "a-first"] as const) {
      resetStore();
      store.scheduled = [
        {
          id: "sp1",
          videoId: "v1",
          targets: [
            { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
            { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
            { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
            { connectedAccountId: "acc-fb", platformPostId: "fb-media" },
          ],
        },
      ];
      const b = [
        { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM" as const, linkedGroupId: null, campaignId: "camp-b" },
        { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE" as const, linkedGroupId: null, campaignId: "camp-b" },
      ];
      const a = [
        { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK" as const, linkedGroupId: null, campaignId: "camp-a" },
        { id: "pp-fb", connectedAccountId: "acc-fb", platformPostId: "fb-media", platform: "FACEBOOK" as const, linkedGroupId: null, campaignId: "camp-a" },
      ];
      store.platformPosts = order === "b-first" ? [...b, ...a] : [...a, ...b];

      await linkFromScheduledPosts(store.userId);
      // Fixed order: deals by id, so camp-a's group is created first.
      expect(store.createdGroups.map((g) => g.postIds.sort())).toEqual([
        ["pp-fb", "pp-tt"],
        ["pp-ig", "pp-yt"],
      ]);
    }
  });

  it("a deal leg and a no-deal leg on the SAME platform land in their own buckets' groups", async () => {
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig-n", platformPostId: "ig-n-media" },
          { connectedAccountId: "acc-ig-d", platformPostId: "ig-d-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-yt-n", platformPostId: "yt-n-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig-n", connectedAccountId: "acc-ig-n", platformPostId: "ig-n-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: null },
      { id: "pp-ig-d", connectedAccountId: "acc-ig-d", platformPostId: "ig-d-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: "camp-x" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: "camp-x" },
      { id: "pp-yt-n", connectedAccountId: "acc-yt-n", platformPostId: "yt-n-media", platform: "YOUTUBE", linkedGroupId: null, campaignId: null },
    ];

    await linkFromScheduledPosts(store.userId);
    expect(store.createdGroups.map((g) => g.postIds.sort())).toEqual([
      ["pp-ig-d", "pp-tt"],
      ["pp-ig-n", "pp-yt-n"],
    ]);
  });

  it("legs the multi-deal repair split off REGROUP in their own bucket (the only path for Ripple posts)", async () => {
    // g1 kept deal A's IG + TikTok; the repair unlinked deal B's YouTube +
    // Facebook. The fuzzy matchers skip Ripple-published posts, so the
    // linker must group B's legs itself.
    store.scheduled = [
      {
        id: "sp1",
        videoId: "v1",
        targets: [
          { connectedAccountId: "acc-ig", platformPostId: "ig-media" },
          { connectedAccountId: "acc-tt", platformPostId: "tt-media" },
          { connectedAccountId: "acc-yt", platformPostId: "yt-media" },
          { connectedAccountId: "acc-fb", platformPostId: "fb-media" },
        ],
      },
    ];
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g1", campaignId: "camp-a" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: "g1", campaignId: "camp-a" },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null, campaignId: "camp-b" },
      { id: "pp-fb", connectedAccountId: "acc-fb", platformPostId: "fb-media", platform: "FACEBOOK", linkedGroupId: null, campaignId: "camp-b" },
    ];
    store.existingLinks = [
      { unifiedVideoId: "g1", platformPostId: "pp-ig" },
      { unifiedVideoId: "g1", platformPostId: "pp-tt" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-fb", "pp-yt"]);
    expect(store.addedLinks).toHaveLength(0);
  });

  it("never adds a leg into an existing group that holds a member of ANOTHER bucket", async () => {
    // g1 = the deal-A IG leg + a deal-B Facebook post (legacy, a rebind).
    // The deal-A TikTok leg must not join: EVERY member must share its bucket.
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g1", campaignId: "camp-a" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: "camp-a" },
      { id: "pp-fb-other", connectedAccountId: "acc-fb", platformPostId: "fb-other", platform: "FACEBOOK", linkedGroupId: "g1", campaignId: "camp-b" },
    ];
    store.existingLinks = [
      { unifiedVideoId: "g1", platformPostId: "pp-ig" },
      { unifiedVideoId: "g1", platformPostId: "pp-fb-other" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.linksCreated).toBe(0);
    expect(store.addedLinks).toHaveLength(0);
  });

  it("STILL adds a same-deal leg into an existing deal group", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g1", campaignId: "camp-a" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: "camp-a" },
    ];
    store.existingLinks = [{ unifiedVideoId: "g1", platformPostId: "pp-ig" }];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.addedLinks).toEqual([{ unifiedVideoId: "g1", platformPostId: "pp-tt" }]);
  });

  it("a manual unmatch between two no-deal legs still holds", async () => {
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
    store.exclusions = [{ platformPostIdA: "pp-ig", platformPostIdB: "pp-tt" }];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("the brand-lock veto still holds between two no-deal legs", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, campaignId: null, manualEarningsOverride: 42.5, overrideSource: "BRAND" },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, campaignId: null, excludeFromEarnings: true },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
  });
});

describe("linkFromScheduledPosts — brand-lock money-safety (F3)", () => {
  // Even legs of the SAME Ripple publish must not launder a creator-dirtied
  // sibling (irrelevant / excluded / self-overridden) into a brand-locked
  // group — the group's `.some()` pay would erase the brand's amount. The
  // linker fails CLOSED (skip the join, log), never 403s — it's a system path.
  const IRR = new Date("2026-06-01T00:00:00Z");
  const BRAND = { manualEarningsOverride: 42.5, overrideSource: "BRAND" as const };

  it("does NOT create a group pairing a brand-locked leg with a marked-irrelevant one", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, ...BRAND },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, markedIrrelevantAt: IRR },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("does NOT create a group pairing a brand-locked leg with an EXCLUDED one", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, ...BRAND },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, excludeFromEarnings: true },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("does NOT create a group pairing a brand-locked leg with a SELF-override one", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, ...BRAND },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null, manualEarningsOverride: 5, overrideSource: "SELF" },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("STILL groups a brand-locked leg with a CLEAN one (no over-blocking)", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: null, ...BRAND },
      { id: "pp-tt", connectedAccountId: "acc-tt", platformPostId: "tt-media", platform: "TIKTOK", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["pp-ig", "pp-tt"]);
  });

  it("does NOT add a marked-irrelevant free leg into a brand-locked existing group", async () => {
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
    // pp-ig (brand-locked) already anchors group g-existing; pp-yt is a free
    // irrelevant leg the linker must refuse to add.
    store.platformPosts = [
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g-existing", ...BRAND },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null, markedIrrelevantAt: IRR },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.linksCreated).toBe(0);
    expect(store.addedLinks).toHaveLength(0);
  });

  it("STILL adds a CLEAN free leg into a brand-locked existing group", async () => {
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
      { id: "pp-ig", connectedAccountId: "acc-ig", platformPostId: "ig-media", platform: "INSTAGRAM", linkedGroupId: "g-existing", ...BRAND },
      { id: "pp-yt", connectedAccountId: "acc-yt", platformPostId: "yt-media", platform: "YOUTUBE", linkedGroupId: null },
    ];

    const result = await linkFromScheduledPosts(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.addedLinks).toEqual([
      { unifiedVideoId: "g-existing", platformPostId: "pp-yt" },
    ]);
  });
});
