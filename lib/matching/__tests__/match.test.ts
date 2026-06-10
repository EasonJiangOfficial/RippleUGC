/**
 * Tests for matchByHash — pairwise dHash grouping across platforms.
 *
 * matchByHash runs BEFORE matchByCaption in the worker. Both must agree
 * on the invariants: cross-platform only, one post per platform, groups
 * capped at 4 (IG + TikTok + YouTube + Facebook).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// FACEBOOK: the hash matcher is platform-agnostic by design — a Facebook
// post hash-joins a group under the same caps as every platform (≤4 links,
// one per platform). The dedicated FACEBOOK tests below pin that FB is a
// full group member (4-platform groups) and that the caps still hold.
type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface LinkRow {
  id: string;
  unifiedVideoId: string;
  platformPostId: string;
  manualOverride: boolean;
}

interface HashSeed {
  platformPostId: string;
  hashValue: string;
  platform: Platform;
  accountId: string;
  /**
   * Campaign of the post's account. Defaults to a shared
   * "campaign-default" so legacy tests keep grouping — posts only ever
   * group within ONE campaign.
   */
  campaignId?: string | null;
}

/** Resolve a seed's campaign: explicit null stays null; undefined → default. */
function campaignOf(h: HashSeed): string | null {
  return h.campaignId === undefined ? "campaign-default" : h.campaignId;
}

const store = vi.hoisted(() => ({
  userId: "user-1",
  hashes: [] as HashSeed[],
  exclusions: [] as { platformPostIdA: string; platformPostIdB: string }[],
  links: [] as LinkRow[],
  groupSeq: 0,
  linkSeq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    platformPostHash: {
      findMany: async () =>
        store.hashes.map((h) => ({
          id: `hash-${h.platformPostId}`,
          platformPostId: h.platformPostId,
          hashValue: h.hashValue,
          platformPost: {
            id: h.platformPostId,
            connectedAccountId: h.accountId,
            connectedAccount: {
              platform: h.platform,
              campaignId: campaignOf(h),
            },
            unifiedVideoLink:
              store.links.find((l) => l.platformPostId === h.platformPostId) ??
              null,
          },
        })),
    },
    matchExclusion: {
      findMany: async () => store.exclusions,
    },
    unifiedVideoLink: {
      count: async ({ where }: any) =>
        store.links.filter((l) => l.unifiedVideoId === where.unifiedVideoId)
          .length,
      // Two callers query a group's links: groupAcceptsPlatform() selects
      // each linked post's platform; groupHasExclusion() selects each
      // link's platformPostId. Return both shapes — Prisma `select` would
      // narrow, but a test double can safely over-return.
      findMany: async ({ where }: any) =>
        store.links
          .filter((l) => l.unifiedVideoId === where.unifiedVideoId)
          .map((l) => {
            const seed = store.hashes.find(
              (h) => h.platformPostId === l.platformPostId,
            );
            return {
              platformPostId: l.platformPostId,
              platformPost: { platform: seed?.platform ?? "INSTAGRAM" },
            };
          }),
      create: async ({ data }: any) => {
        const row: LinkRow = {
          id: `link-${++store.linkSeq}`,
          unifiedVideoId: data.unifiedVideoId,
          platformPostId: data.platformPostId,
          manualOverride: data.manualOverride ?? false,
        };
        store.links.push(row);
        return row;
      },
    },
    unifiedVideo: {
      create: async ({ data }: any) => {
        const id = `uv-${++store.groupSeq}`;
        const created = data.links.create.map((l: any) => {
          const row: LinkRow = {
            id: `link-${++store.linkSeq}`,
            unifiedVideoId: id,
            platformPostId: l.platformPostId,
            manualOverride: l.manualOverride ?? false,
          };
          store.links.push(row);
          return row;
        });
        return { id, links: created };
      },
    },
  };
  return { prisma };
});

import { matchByHash } from "@/lib/matching/match";

const SAME = "ffffffffffffffff"; // distance 0 → always a hash match
const FAR = "0000000000000000"; // distance 64 from SAME

function resetStore() {
  store.hashes = [];
  store.exclusions = [];
  store.links = [];
  store.groupSeq = 0;
  store.linkSeq = 0;
}

beforeEach(resetStore);

describe("matchByHash", () => {
  it("groups an IG + TikTok pair with matching hashes", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
  });

  it("groups an IG + YouTube pair with matching hashes", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.links.map((l) => l.platformPostId).sort()).toEqual(["ig", "yt"]);
  });

  it("does NOT group two same-platform posts even with identical hashes", async () => {
    store.hashes = [
      { platformPostId: "tt1", hashValue: SAME, platform: "TIKTOK", accountId: "a1" },
      { platformPostId: "tt2", hashValue: SAME, platform: "TIKTOK", accountId: "a2" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("does NOT group posts whose hashes are far apart", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: FAR, platform: "TIKTOK", accountId: "a-tt" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  // ── FACEBOOK — a full matchable platform (4-platform groups) ──
  // The hash matcher is platform-agnostic: a FB post hash-joins groups under
  // the same caps as every other platform (≤4 links, one per platform).

  it("groups an IG + Facebook pair with matching hashes (no crash, no silent drop)", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.links.map((l) => l.platformPostId).sort()).toEqual(["fb", "ig"]);
  });

  it("ADDS a Facebook post to an IG+TT+YT group as the 4th platform (INVERTED PIN)", async () => {
    // This used to pin "the ≤3-links cap blocks FB from a full group" —
    // groups now cap at 4, so the same scenario must hash-join FB into g1.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g1", platformPostId: "yt", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);

    expect(result.linksCreated).toBe(1);
    expect(
      store.links.some(
        (l) => l.unifiedVideoId === "g1" && l.platformPostId === "fb",
      ),
    ).toBe(true);
  });

  it("does NOT add a 2nd Facebook post to a group that already has one (one per platform)", async () => {
    // g1 already holds an IG + FB pair; a second FB from another account
    // hash-matches but the one-per-platform rule must keep it out.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "fb1", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb1" },
      { platformPostId: "fb2", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb2" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "fb1", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);

    expect(result.linksCreated).toBe(0);
    expect(store.links.some((l) => l.platformPostId === "fb2")).toBe(false);
  });

  it("does NOT add anything to a group that is already full (4 links)", async () => {
    // ig/tt/yt/fb are a full 4-platform group; a same-hash IG post from a
    // 2nd Instagram account stays out (cap + one-per-platform).
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
      { platformPostId: "ig2", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig2" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g1", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g1", platformPostId: "fb", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);

    expect(result.linksCreated).toBe(0);
    expect(store.links).toHaveLength(4);
  });

  it("respects MatchExclusion", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "tt" }];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("adds a free post to an existing 1-platform group when platforms differ", async () => {
    // ig is already in group g1 alone; tt is free and hash-matches ig.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.links.some((l) => l.unifiedVideoId === "g1" && l.platformPostId === "tt")).toBe(true);
  });

  it("does not touch a pair when either side has manualOverride", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: true },
    ];

    const result = await matchByHash(store.userId);
    // tt must NOT be auto-added to a manually-curated group.
    expect(result.linksCreated).toBe(0);
    expect(store.links.some((l) => l.platformPostId === "tt")).toBe(false);
  });

  it("does nothing when both posts are already in the same group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
  });

  it("allows a 3rd platform (YouTube) to join an existing IG+TikTok hash group", async () => {
    // REGRESSION: with YouTube as a 3rd platform a group can legitimately
    // hold 3 posts. A free YouTube post hash-matching an IG already in a
    // 2-post IG+TikTok group must be added — the group is NOT "full" at 2.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
    ];

    await matchByHash(store.userId);

    const g1Posts = store.links
      .filter((l) => l.unifiedVideoId === "g1")
      .map((l) => l.platformPostId)
      .sort();
    expect(g1Posts).toEqual(["ig", "tt", "yt"]);
  });

  it("does not add a free post to a group when it is excluded against a NON-matching member", async () => {
    // Transitive-exclusion regression: g1 holds IG + YT. A free TikTok post
    // hash-matches IG, but the user manually unmatched that TikTok from YT.
    // The direct IG↔TT pair carries no exclusion, yet adding TT to g1 would
    // co-group it with YT — silently undoing the unmatch. It must be refused.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "yt", hashValue: FAR, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "yt", manualOverride: false },
    ];
    // User unmatched TT from YT.
    store.exclusions = [{ platformPostIdA: "tt", platformPostIdB: "yt" }];

    const result = await matchByHash(store.userId);

    // TT must NOT join g1 — it would re-group with the YT it was unmatched from.
    expect(result.linksCreated).toBe(0);
    expect(store.links.some((l) => l.platformPostId === "tt")).toBe(false);
  });

  it("never adds a same-platform post into a group that already has that platform", async () => {
    // g1 holds an IG post; a second IG post hash-matches it. It must NOT
    // be added — one post per platform per group.
    store.hashes = [
      { platformPostId: "ig1", hashValue: SAME, platform: "INSTAGRAM", accountId: "a1" },
      { platformPostId: "ig2", hashValue: SAME, platform: "INSTAGRAM", accountId: "a2" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a3" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig1", manualOverride: false },
    ];

    await matchByHash(store.userId);

    const g1Posts = store.links
      .filter((l) => l.unifiedVideoId === "g1")
      .map((l) => l.platformPostId);
    // ig2 (same platform as ig1) must never join g1.
    expect(g1Posts).not.toContain("ig2");
    // Every group has distinct platforms.
    const byGroup = new Map<string, Platform[]>();
    for (const l of store.links) {
      const p = store.hashes.find((h) => h.platformPostId === l.platformPostId)!.platform;
      const arr = byGroup.get(l.unifiedVideoId) ?? [];
      arr.push(p);
      byGroup.set(l.unifiedVideoId, arr);
    }
    for (const platforms of byGroup.values()) {
      expect(new Set(platforms).size).toBe(platforms.length);
    }
  });
});

describe("matchByHash — same-campaign constraint", () => {
  it("groups an IG + TikTok pair from the SAME campaign", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(1);
  });

  it("does NOT group posts from DIFFERENT campaigns even with identical hashes", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "phrasly" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "liftoff" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
  });

  it("does NOT group posts when EITHER campaignId is null", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("does NOT add a free cross-campaign post into an existing group", async () => {
    // ig sits alone in g1 (campaign phrasly); tt hash-matches but belongs
    // to a different campaign — it must not be added.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "phrasly" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "liftoff" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(0);
    expect(store.links.some((l) => l.platformPostId === "tt")).toBe(false);
  });
});
