/**
 * Tests for the 3-way cross-platform video matcher (matchByCaption).
 *
 * This is the regression suite for the bug class where the matcher /
 * UI was implicitly built for Instagram + TikTok only and silently
 * mishandled YouTube as a 3rd platform.
 *
 * Strategy: an in-memory Prisma double seeded per-test with PlatformPost
 * rows. We assert on the UnifiedVideo groups the matcher persists, NOT
 * on internal scoring — behavior, not implementation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface PostSeed {
  id: string;
  platform: Platform;
  accountId: string;
  caption: string | null;
  postedAt: Date;
  hashValue?: string;
  hashFailed?: boolean;
}

interface CreatedGroup {
  id: string;
  userId: string;
  postIds: string[];
}

const store = vi.hoisted(() => ({
  userId: "user-1",
  posts: [] as PostSeed[],
  exclusions: [] as { platformPostIdA: string; platformPostIdB: string }[],
  groups: [] as CreatedGroup[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    platformPost: {
      findMany: async ({ where }: any = {}) => {
        // Mirror matchByCaption's query: video posts of a user with no link.
        return store.posts.map((p) => ({
          id: p.id,
          caption: p.caption,
          postedAt: p.postedAt,
          connectedAccountId: p.accountId,
          connectedAccount: { platform: p.platform },
          hash:
            p.hashValue !== undefined || p.hashFailed !== undefined
              ? {
                  hashValue: p.hashValue ?? "",
                  hashFailed: p.hashFailed ?? false,
                }
              : null,
        }));
      },
    },
    matchExclusion: {
      findMany: async () =>
        store.exclusions.map((e) => ({
          platformPostIdA: e.platformPostIdA,
          platformPostIdB: e.platformPostIdB,
        })),
    },
    unifiedVideo: {
      create: async ({ data }: any) => {
        const id = `uv-${++store.seq}`;
        const postIds = data.links.create.map(
          (l: any) => l.platformPostId as string,
        );
        store.groups.push({ id, userId: data.userId, postIds });
        return { id };
      },
    },
  };
  return { prisma };
});

import { matchByCaption } from "@/lib/matching/caption-match";

// dHash hex helpers — two identical hashes have distance 0 (a hash hit).
const HASH_A = "ffffffffffffffff";
const HASH_B = "0000000000000000"; // distance 64 from HASH_A (no hit)

function resetStore() {
  store.posts = [];
  store.exclusions = [];
  store.groups = [];
  store.seq = 0;
}

/** Find the group containing a given post id, if any. */
function groupOf(postId: string): CreatedGroup | undefined {
  return store.groups.find((g) => g.postIds.includes(postId));
}

beforeEach(resetStore);

describe("matchByCaption — 3-way cross-platform grouping", () => {
  it("groups one video on IG + TikTok + YouTube into ONE UnifiedVideo with 3 links", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "morning workout routine vlog", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "morning workout routine vlog", postedAt: t },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "morning workout routine vlog", postedAt: t },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(3);
    expect(store.groups).toHaveLength(1);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt", "yt"]);
  });

  it("groups IG + TikTok only into a 2-link group (no YouTube present)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "sunset beach timelapse clip", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "sunset beach timelapse clip", postedAt: t },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt"]);
  });

  it("creates NO group for a YouTube-only post (single platform)", async () => {
    store.posts = [
      {
        id: "yt",
        platform: "YOUTUBE",
        accountId: "a-yt",
        caption: "a unique youtube only upload",
        postedAt: new Date("2026-01-01T12:00:00Z"),
      },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
    expect(store.groups).toHaveLength(0);
  });

  it("creates NO group for a single IG post even with matchable content", async () => {
    store.posts = [
      {
        id: "ig",
        platform: "INSTAGRAM",
        accountId: "a-ig",
        caption: "lone instagram reel here",
        postedAt: new Date("2026-01-01T12:00:00Z"),
      },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(store.groups).toHaveLength(0);
  });

  it("NEVER co-groups two posts from the SAME platform (two TikToks)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "tt1", platform: "TIKTOK", accountId: "a-tt1", caption: "identical caption text here", postedAt: t },
      { id: "tt2", platform: "TIKTOK", accountId: "a-tt2", caption: "identical caption text here", postedAt: t },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(0);
    expect(store.groups).toHaveLength(0);
  });

  it("NEVER co-groups two YouTube posts even with identical captions + same time", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", accountId: "a-yt1", caption: "same youtube caption words", postedAt: t },
      { id: "yt2", platform: "YOUTUBE", accountId: "a-yt2", caption: "same youtube caption words", postedAt: t },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("enforces one-per-platform cap: 2 IG + 1 TikTok yields a 2-link group, the 2nd IG stays out", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig1", platform: "INSTAGRAM", accountId: "a-ig1", caption: "caption that all three share", postedAt: t },
      { id: "ig2", platform: "INSTAGRAM", accountId: "a-ig2", caption: "caption that all three share", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "caption that all three share", postedAt: t },
    ];

    const result = await matchByCaption(store.userId);

    // Exactly one group of 2; one IG post is left ungrouped.
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    const g = store.groups[0];
    expect(g.postIds).toContain("tt");
    // Exactly one of the two IG posts is in the group, never both.
    const igInGroup = ["ig1", "ig2"].filter((id) => g.postIds.includes(id));
    expect(igInGroup).toHaveLength(1);
  });

  it("never produces a group with 4+ posts even with 2 IG + 2 TikTok + 2 YouTube", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig1", platform: "INSTAGRAM", accountId: "a1", caption: "shared viral caption text", postedAt: t },
      { id: "ig2", platform: "INSTAGRAM", accountId: "a2", caption: "shared viral caption text", postedAt: t },
      { id: "tt1", platform: "TIKTOK", accountId: "a3", caption: "shared viral caption text", postedAt: t },
      { id: "tt2", platform: "TIKTOK", accountId: "a4", caption: "shared viral caption text", postedAt: t },
      { id: "yt1", platform: "YOUTUBE", accountId: "a5", caption: "shared viral caption text", postedAt: t },
      { id: "yt2", platform: "YOUTUBE", accountId: "a6", caption: "shared viral caption text", postedAt: t },
    ];

    await matchByCaption(store.userId);

    for (const g of store.groups) {
      expect(g.postIds.length).toBeLessThanOrEqual(3);
      // No group may contain two posts of the same platform.
      const platforms = g.postIds.map(
        (id) => store.posts.find((p) => p.id === id)!.platform,
      );
      expect(new Set(platforms).size).toBe(platforms.length);
    }
  });

  it("transitively merges: IG↔TT and IG↔YT both match → all 3 merge into one capped group", async () => {
    const t0 = new Date("2026-01-01T12:00:00Z");
    // IG shares caption with TT, and IG is posted near YT (time signal).
    // TT and YT are never a direct strong pair, but merge via IG.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "the anchor caption everyone copies", postedAt: t0 },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "the anchor caption everyone copies", postedAt: new Date("2026-01-01T20:00:00Z") },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "totally different youtube words", postedAt: t0 },
    ];

    const result = await matchByCaption(store.userId);

    // IG↔TT match on caption; IG↔YT match on time (same minute).
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(3);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt", "yt"]);
  });

  it("treats the time window as an OR signal — pairs captioned-differently posts within 10 min", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "instagram has its own caption", postedAt: new Date("2026-01-01T12:00:00Z") },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "tiktok says something else entirely", postedAt: new Date("2026-01-01T12:05:00Z") },
    ];

    const result = await matchByCaption(store.userId);

    // No caption overlap, no hashes — only the 5-min time proximity links them.
    expect(result.groupsCreated).toBe(1);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt"]);
  });

  it("does NOT pair captioned-differently posts when posted far apart (no signal at all)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "instagram caption alpha bravo", postedAt: new Date("2026-01-01T12:00:00Z") },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "tiktok caption charlie delta", postedAt: new Date("2026-01-03T12:00:00Z") },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("pairs on thumbnail hash alone when captions differ and times are far apart", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "one caption", postedAt: new Date("2026-01-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "different caption", postedAt: new Date("2026-02-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt"]);
  });

  it("ignores a hash flagged hashFailed — that post must not pair on hash", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "alpha bravo charlie", postedAt: new Date("2026-01-01T12:00:00Z"), hashValue: HASH_A, hashFailed: true },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "delta echo foxtrot", postedAt: new Date("2026-03-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false },
    ];

    const result = await matchByCaption(store.userId);
    // hashFailed strips ig's hash → no hash signal, captions differ, times far → no group.
    expect(result.groupsCreated).toBe(0);
  });

  it("respects MatchExclusion — an excluded IG/TT pair is never grouped", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "excluded pair caption text", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "excluded pair caption text", postedAt: t },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "tt" }];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("respects MatchExclusion regardless of stored id order (B,A vs A,B)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "zzz", platform: "INSTAGRAM", accountId: "a-ig", caption: "order independent exclusion", postedAt: t },
      { id: "aaa", platform: "TIKTOK", accountId: "a-tt", caption: "order independent exclusion", postedAt: t },
    ];
    // Stored as (zzz, aaa) — not canonically sorted; matcher must still honor it.
    store.exclusions = [{ platformPostIdA: "zzz", platformPostIdB: "aaa" }];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("an exclusion on IG↔YT still allows IG↔TT and TT↔YT, capping the group at the allowed pair", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "everyone shares this caption", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "everyone shares this caption", postedAt: t },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "everyone shares this caption", postedAt: t },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "yt" }];

    await matchByCaption(store.userId);

    // IG↔TT and TT↔YT both still match, so all three transitively merge via TT.
    // The exclusion only blocks the *direct* IG↔YT comparison.
    expect(store.groups).toHaveLength(1);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt", "yt"]);
  });

  it("strongest-first: a 3-signal IG/TT pair wins over a competing 1-signal pair", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    // ig pairs with tt-strong on caption + time + hash (3 signals)
    // ig also pairs with tt-weak on caption only — but tt-weak is same
    // platform as tt-strong, so only one TikTok can join ig's group.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "shared caption among posts", postedAt: t, hashValue: HASH_A, hashFailed: false },
      { id: "tt-strong", platform: "TIKTOK", accountId: "a-tts", caption: "shared caption among posts", postedAt: t, hashValue: HASH_A, hashFailed: false },
      { id: "tt-weak", platform: "TIKTOK", accountId: "a-ttw", caption: "shared caption among posts", postedAt: new Date("2026-06-01T12:00:00Z"), hashValue: HASH_B, hashFailed: false },
    ];

    await matchByCaption(store.userId);

    const g = groupOf("ig");
    expect(g).toBeDefined();
    // The 3-signal partner must be the one chosen for ig.
    expect(g!.postIds).toContain("tt-strong");
    expect(g!.postIds).not.toContain("tt-weak");
  });

  it("handles an empty post set without error", async () => {
    const result = await matchByCaption(store.userId);
    expect(result).toEqual({ groupsCreated: 0, linksCreated: 0 });
  });

  it("does not match posts with null or empty captions on caption signal alone", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: null, postedAt: new Date("2026-01-01T12:00:00Z") },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "", postedAt: new Date("2026-05-01T12:00:00Z") },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("two independent cross-platform videos produce two separate groups", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    // The two videos must share NO words AND be posted far apart, else
    // a stray time/caption signal would merge them.
    store.posts = [
      { id: "ig-a", platform: "INSTAGRAM", accountId: "a1", caption: "alpha bravo charlie delta", postedAt: new Date("2026-01-01T12:00:00Z") },
      { id: "tt-a", platform: "TIKTOK", accountId: "a2", caption: "alpha bravo charlie delta", postedAt: new Date("2026-01-01T12:00:00Z") },
      { id: "ig-b", platform: "INSTAGRAM", accountId: "a3", caption: "echo foxtrot golf hotel", postedAt: new Date("2026-06-01T12:00:00Z") },
      { id: "yt-b", platform: "YOUTUBE", accountId: "a4", caption: "echo foxtrot golf hotel", postedAt: new Date("2026-06-01T12:00:00Z") },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(2);
    expect(groupOf("ig-a")!.postIds.sort()).toEqual(["ig-a", "tt-a"]);
    expect(groupOf("ig-b")!.postIds.sort()).toEqual(["ig-b", "yt-b"]);
    // The two videos are in different groups.
    expect(groupOf("ig-a")!.id).not.toBe(groupOf("ig-b")!.id);
  });
});
