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

// FACEBOOK: the caption matcher is platform-agnostic by design — a Facebook
// post caption-joins a group under the same caps as every platform (≤4
// links, one per platform). The dedicated FACEBOOK test below pins that FB
// is a full group member (no crash, no silent drop).
type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface PostSeed {
  id: string;
  platform: Platform;
  accountId: string;
  caption: string | null;
  postedAt: Date;
  hashValue?: string;
  hashFailed?: boolean;
  /**
   * Campaign the post's account belongs to. Defaults to a shared
   * "campaign-default" so legacy tests (which never set it) keep
   * grouping — posts only ever group within ONE campaign.
   */
  campaignId?: string | null;
  /** Brand-lock money-safety flags (F3). Default: clean/unlocked. */
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
  markedIrrelevantAt?: Date | null;
  excludeFromEarnings?: boolean;
}

/** A pre-existing UnifiedVideo, used to exercise the phase-3 backfill. */
interface ExistingGroupSeed {
  id: string;
  members: PostSeed[];
}

interface CreatedGroup {
  id: string;
  userId: string;
  postIds: string[];
}

/** Resolve a post's campaign: explicit null stays null; undefined → default. */
function campaignOf(p: PostSeed): string | null {
  return p.campaignId === undefined ? "campaign-default" : p.campaignId;
}

const store = vi.hoisted(() => ({
  userId: "user-1",
  posts: [] as PostSeed[],
  exclusions: [] as { platformPostIdA: string; platformPostIdB: string }[],
  existingGroups: [] as ExistingGroupSeed[],
  groups: [] as CreatedGroup[],
  /** Phase-3 backfill links: { groupId, platformPostId }. */
  backfilled: [] as { groupId: string; platformPostId: string }[],
  /** Post ids a concurrent pass already linked (unique-constraint double). */
  taken: new Set<string>(),
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const campaignFor = (p: PostSeed): string | null =>
    p.campaignId === undefined ? "campaign-default" : p.campaignId;
  // Brand-lock flags (F3): the matcher selects these onto every post + group
  // member. Default clean/unlocked so all legacy tests behave unchanged.
  const brandFlagsOf = (p: PostSeed) => ({
    manualEarningsOverride: p.manualEarningsOverride ?? null,
    overrideSource: p.overrideSource ?? null,
    markedIrrelevantAt: p.markedIrrelevantAt ?? null,
    excludeFromEarnings: p.excludeFromEarnings ?? false,
  });

  const prisma = {
    platformPost: {
      findMany: async () => {
        calls.push("load-posts");
        // Mirror matchByCaption's query: video posts of a user with no link.
        return store.posts.map((p) => ({
          id: p.id,
          caption: p.caption,
          postedAt: p.postedAt,
          connectedAccountId: p.accountId,
          connectedAccount: {
            platform: p.platform,
            campaignId: campaignFor(p),
          },
          hash:
            p.hashValue !== undefined || p.hashFailed !== undefined
              ? {
                  hashValue: p.hashValue ?? "",
                  hashFailed: p.hashFailed ?? false,
                }
              : null,
          ...brandFlagsOf(p),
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
        const postIds = data.links.create.map(
          (l: any) => l.platformPostId as string,
        );
        // UnifiedVideoLink.platformPostId is unique: a post already in a
        // group (e.g. grouped by a concurrent pass) fails the whole create.
        if (postIds.some((id: string) => store.taken.has(id))) {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
        const id = `uv-${++store.seq}`;
        store.groups.push({ id, userId: data.userId, postIds });
        return { id };
      },
      findMany: async () =>
        // Mirror the phase-3 query: existing UnifiedVideos with their links.
        store.existingGroups.map((g) => ({
          id: g.id,
          links: g.members.map((m) => ({
            platformPost: {
              id: m.id,
              caption: m.caption,
              postedAt: m.postedAt,
              connectedAccount: {
                platform: m.platform,
                campaignId: campaignFor(m),
              },
              hash:
                m.hashValue !== undefined || m.hashFailed !== undefined
                  ? {
                      hashValue: m.hashValue ?? "",
                      hashFailed: m.hashFailed ?? false,
                    }
                  : null,
              ...brandFlagsOf(m),
            },
          })),
        })),
    },
    unifiedVideoLink: {
      create: async ({ data }: any) => {
        store.backfilled.push({
          groupId: data.unifiedVideoId,
          platformPostId: data.platformPostId,
        });
        return { id: `uvl-${++store.seq}` };
      },
    },
  };
  return { prisma };
});

// The multi-deal repair has its own suite (split-mixed-groups.test.ts).
// Here it is a spy, so these tests stay about grouping — and the ordering
// test below can prove the repair runs BEFORE the posts are read.
const calls = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/matching/split-mixed-groups", () => ({
  splitMixedBucketGroups: vi.fn(async () => {
    calls.push("repair");
    return { groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 0 };
  }),
}));

import { matchByCaption } from "@/lib/matching/caption-match";
import { splitMixedBucketGroups } from "@/lib/matching/split-mixed-groups";

// dHash hex helpers — two identical hashes have distance 0 (a hash hit).
const HASH_A = "ffffffffffffffff";
const HASH_B = "0000000000000000"; // distance 64 from HASH_A (no hit)

function resetStore() {
  store.posts = [];
  store.exclusions = [];
  store.existingGroups = [];
  store.groups = [];
  store.backfilled = [];
  store.taken = new Set();
  store.seq = 0;
  calls.length = 0;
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

  it("groups an IG + Facebook pair on caption signal (FACEBOOK pin)", async () => {
    // FACEBOOK is a full matchable platform (the manual-match APIs accept it
    // too) — the caption matcher groups an FB post under the same caps as
    // any platform.
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "weekly recipe drop episode four", postedAt: t },
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption: "weekly recipe drop episode four", postedAt: t },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.groups[0].postIds.sort()).toEqual(["fb", "ig"]);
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
      expect(g.postIds.length).toBeLessThanOrEqual(4);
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

  it("phase-2 merges disjoint groups into ONE 4-platform group (IG+TT ∪ YT+FB)", async () => {
    // All four share a caption — pairing forms partial groups, and the
    // phase-2 cross-group merge (combined platform count ≤ 4, raised from
    // ≤ 3 with Facebook matching) must collapse them into a single
    // 4-platform UnifiedVideo instead of leaving two 2-platform groups.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "same words everywhere always", postedAt: new Date("2026-01-01T12:00:00Z") },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "same words everywhere always", postedAt: new Date("2026-01-01T20:00:00Z") },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "same words everywhere always", postedAt: new Date("2026-01-02T09:00:00Z") },
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption: "same words everywhere always", postedAt: new Date("2026-01-02T15:00:00Z") },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(4);
    expect(store.groups[0].postIds.sort()).toEqual(["fb", "ig", "tt", "yt"]);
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

  it("honors an IG↔YT exclusion transitively — TT bridges them but they never co-group", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "everyone shares this caption", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "everyone shares this caption", postedAt: t },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "everyone shares this caption", postedAt: t },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "yt" }];

    await matchByCaption(store.userId);

    // The user manually unmatched IG↔YT. IG↔TT and TT↔YT still match, but a
    // transitive merge would silently put IG and YT back together — that
    // would defeat the unmatch. The matcher must honor the exclusion
    // transitively: the strongest pair forms a group, then the post that
    // is excluded against a current member is refused. Exactly one of YT
    // or IG joins the IG/TT/YT trio; the excluded pair never co-groups.
    expect(store.groups).toHaveLength(1);
    const grouped = store.groups[0].postIds;
    expect(grouped).toContain("tt");
    expect(grouped).toHaveLength(2);
    // IG and YT are NEVER in the same group.
    expect(grouped.includes("ig") && grouped.includes("yt")).toBe(false);
  });

  it("a manually-unmatched 2-post pair stays apart even when a 3rd platform shares the caption", async () => {
    // Regression for the core unmatch bug: a user unmatched IG↔TT (so the
    // group dissolved and an exclusion was written). On the NEXT match run a
    // YouTube post with the same caption must not act as a bridge that
    // re-merges IG and TT into one UnifiedVideo.
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "the unmatched shared caption", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "the unmatched shared caption", postedAt: t },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "the unmatched shared caption", postedAt: t },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "tt" }];

    await matchByCaption(store.userId);

    // IG and TT must never share a group — the exclusion is permanent.
    for (const g of store.groups) {
      expect(g.postIds.includes("ig") && g.postIds.includes("tt")).toBe(false);
    }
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

describe("matchByCaption — same-campaign constraint", () => {
  it("groups two posts from the SAME campaign", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "same campaign workout clip", postedAt: t, campaignId: "camp-x" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "same campaign workout clip", postedAt: t, campaignId: "camp-x" },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(1);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt"]);
  });

  it("NEVER groups posts from DIFFERENT campaigns, even with identical caption + same time", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    // The exact false-match scenario: a liftoff YouTube video and a
    // Phrasly IG video posted the same minute with the same caption.
    store.posts = [
      { id: "ig-phrasly", platform: "INSTAGRAM", accountId: "a-ig", caption: "check out this awesome tool", postedAt: t, campaignId: "phrasly" },
      { id: "yt-liftoff", platform: "YOUTUBE", accountId: "a-yt", caption: "check out this awesome tool", postedAt: t, campaignId: "liftoff" },
    ];

    const result = await matchByCaption(store.userId);

    expect(result.groupsCreated).toBe(0);
    expect(store.groups).toHaveLength(0);
  });

  it("NEVER groups posts from different campaigns even when thumbnail hashes are identical", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "campaign one caption", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-a" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "campaign two caption", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-b" },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("NEVER groups a no-deal post with a deal post (EITHER campaignId null)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "null campaign caption text", postedAt: t, campaignId: null },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "null campaign caption text", postedAt: t, campaignId: "camp-x" },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("NEVER groups a no-deal post with a deal post even on an identical hash", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "one", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-x" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "two", postedAt: new Date("2026-03-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false, campaignId: null },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("(a) a no-deal post NEVER bridges two DIFFERENT deal-A videos into one group", async () => {
    // Verification finding (a) against the v2 rule: YT (no deal) matched X on
    // caption and Y on hash, so X and Y — two different deal-A videos — landed
    // in one group and deal A paid one video instead of two.
    store.posts = [
      { id: "x", platform: "INSTAGRAM", accountId: "a-ig", caption: "alpha bravo charlie delta echo", postedAt: new Date("2026-01-01T12:00:00Z"), hashValue: HASH_B, hashFailed: false, campaignId: "camp-a" },
      { id: "y", platform: "TIKTOK", accountId: "a-tt", caption: "zulu yankee xray whiskey", postedAt: new Date("2026-02-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false, campaignId: "camp-a" },
      { id: "z", platform: "YOUTUBE", accountId: "a-yt", caption: "alpha bravo charlie delta echo", postedAt: new Date("2026-03-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false, campaignId: null },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(store.groups.some((g) => g.postIds.includes("x") && g.postIds.includes("y"))).toBe(false);
  });

  it("phase 2: a no-deal post NEVER joins a deal pair (IG deal + TT deal + YT no deal)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    const caption = "deal pair plus a no deal copy";
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-a" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-a" },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: null },
    ];

    await matchByCaption(store.userId);
    expect(store.groups.map((g) => g.postIds.sort())).toEqual([["ig", "tt"]]);
  });

  it("phase 2: a deal pair and a no-deal pair NEVER merge into one group", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "first pair caption words here", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-a" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "first pair caption words here", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: "camp-a" },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "second pair other words entirely", postedAt: new Date(t.getTime() + 5 * 60_000), hashValue: HASH_B, hashFailed: false, campaignId: null },
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption: "second pair other words entirely", postedAt: new Date(t.getTime() + 5 * 60_000), hashValue: HASH_B, hashFailed: false, campaignId: null },
    ];

    await matchByCaption(store.userId);
    expect(store.groups.map((g) => g.postIds.sort())).toEqual([["ig", "tt"], ["fb", "yt"]]);
  });

  it("NEVER lets a no-deal post BRIDGE two deals in phase 2 (IG deal A + TT no deal + YT deal B)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    const caption = "bridge two deals through a no deal post";
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: "camp-a" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: "camp-b" },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });
});

describe("matchByCaption — the no-deal bucket (deal-rule.ts, exact buckets)", () => {
  // Meer Niazi, 2026-11-04: 4 live accounts, all detached on 10-24, 29 posts
  // from 11-01 to 11-04 and ZERO grouped — his calendar counted each video
  // once per platform. Two no-deal posts of ONE user group on the same
  // signals and thresholds; a no-deal post and a deal post never do.
  const t = new Date("2026-11-02T15:00:00Z");

  it("groups one no-deal video on IG + TikTok + Facebook + YouTube into ONE group", async () => {
    const caption = "day 3 of posting my morning routine";
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: null },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption, postedAt: t, campaignId: null },
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: null },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.groups[0].postIds.sort()).toEqual(["fb", "ig", "tt", "yt"]);
  });

  it("groups two no-deal posts on a thumbnail hash alone (captions differ, hours apart)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "alpha", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: null },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "omega", postedAt: new Date(t.getTime() + 5 * 3600_000), hashValue: HASH_A, hashFailed: false, campaignId: null },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(1);
  });

  it("uses the SAME thresholds: two no-deal posts with no signal stay apart", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "alpha bravo charlie", postedAt: t, hashValue: HASH_A, hashFailed: false, campaignId: null },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "delta echo foxtrot", postedAt: new Date(t.getTime() + 3600_000), hashValue: HASH_B, hashFailed: false, campaignId: null },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("a manual unmatch between two no-deal posts still holds", async () => {
    const caption = "no deal but the user said these differ";
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: null },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "tt" }];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("the brand-lock veto still holds between two no-deal posts", async () => {
    const caption = "no deal brand lock caption shared";
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: null, manualEarningsOverride: 42.5, overrideSource: "BRAND" },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null, markedIrrelevantAt: new Date("2026-11-03T00:00:00Z") },
    ];

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("phase-3 backfills a no-deal post into an all-no-deal group", async () => {
    const caption = "no deal backfill caption shared";
    store.existingGroups = [
      {
        id: "uv-null",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: null },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: null },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toEqual([{ groupId: "uv-null", platformPostId: "yt" }]);
  });

  it("phase-3 NEVER backfills a no-deal post into a deal group", async () => {
    const caption = "no deal into deal backfill caption";
    store.existingGroups = [
      {
        id: "uv-deal",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: "camp-x" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: "camp-x" },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: null },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });

  it("phase-3 NEVER backfills a deal post into an all-no-deal group", async () => {
    const caption = "deal into no deal backfill caption";
    store.existingGroups = [
      {
        id: "uv-null",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: null },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
        ],
      },
    ];
    store.posts = [
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption, postedAt: t, campaignId: "camp-x" },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });

  it("(c) phase 3 NEVER puts a deal-A AND a deal-B post into one no-deal group in a single pass", async () => {
    // Verification finding (c) against the v2 rule, reproduced there. Each
    // post is checked against the group's running bucket set, which includes
    // the posts this pass has already assigned.
    const caption = "one no deal group two deal posts";
    store.existingGroups = [
      {
        id: "uv-null",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: null },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: "camp-a" },
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption, postedAt: t, campaignId: "camp-b" },
    ];
    const deals: Record<string, string | null> = { ig: null, tt: null, yt: "camp-a", fb: "camp-b" };

    await matchByCaption(store.userId);
    const joined = store.backfilled.filter((b) => b.groupId === "uv-null").map((b) => b.platformPostId);
    const groupDeals = new Set(["ig", "tt", ...joined].map((id) => deals[id]).filter((d) => d !== null));
    expect(groupDeals.size).toBeLessThanOrEqual(1);
  });

  it("phase-3 NEVER grows a legacy deal + no-deal group (from before this rule)", async () => {
    const caption = "legacy mixed group caption";
    store.existingGroups = [
      {
        id: "uv-mixed",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: "camp-a" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: null },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: "camp-a" },
      { id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption, postedAt: t, campaignId: null },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });

  it("phase-3 NEVER backfills even a no-deal post into a group that already spans two deals", async () => {
    const caption = "legacy two deal group caption";
    store.existingGroups = [
      {
        id: "uv-ab",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t, campaignId: "camp-a" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t, campaignId: "camp-b" },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption, postedAt: t, campaignId: null },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });
});

describe("matchByCaption — multi-deal repair and concurrent passes", () => {
  it("runs the multi-deal repair FIRST, before any post is read", async () => {
    await matchByCaption(store.userId);
    expect(splitMixedBucketGroups).toHaveBeenCalledWith(store.userId);
    expect(calls.slice(0, 2)).toEqual(["repair", "load-posts"]);
  });

  it("a failing repair never stops matching", async () => {
    vi.mocked(splitMixedBucketGroups).mockRejectedValueOnce(new Error("db down"));
    const caption = "repair failed but matching goes on";
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption, postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption, postedAt: t },
    ];
    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(1);
  });

  it("a group a concurrent pass already linked is skipped, and the pass goes on", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "first video caption here", postedAt: t },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "first video caption here", postedAt: t },
      { id: "ig2", platform: "INSTAGRAM", accountId: "a-ig", caption: "second clip totally different words", postedAt: new Date("2026-02-01T12:00:00Z") },
      { id: "tt2", platform: "TIKTOK", accountId: "a-tt", caption: "second clip totally different words", postedAt: new Date("2026-02-01T12:00:00Z") },
    ];
    store.taken = new Set(["tt"]); // the other pass grouped tt first

    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.groups.map((g) => g.postIds.sort())).toEqual([["ig2", "tt2"]]);
  });
});

describe("matchByCaption — phase-3 backfill constraints", () => {
  it("backfills a new-platform post into a same-campaign group on a caption match", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    // An existing IG+TikTok group; a YouTube post for the same video is
    // still unlinked and shares the caption + campaign.
    store.existingGroups = [
      {
        id: "uv-existing",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "the shared backfill caption", postedAt: t, campaignId: "camp-x" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "the shared backfill caption", postedAt: t, campaignId: "camp-x" },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "the shared backfill caption", postedAt: t, campaignId: "camp-x" },
    ];

    await matchByCaption(store.userId);

    expect(store.backfilled).toHaveLength(1);
    expect(store.backfilled[0]).toEqual({
      groupId: "uv-existing",
      platformPostId: "yt",
    });
  });

  it("phase-3 backfill REJECTS a time-only match (no caption, no hash)", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    // The unlinked YouTube post is posted in the same minute as the
    // group members but shares NO caption words and has no hash. Under
    // the old time-only rule this falsely backfilled; it must not now.
    store.existingGroups = [
      {
        id: "uv-existing",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "alpha bravo charlie group", postedAt: t, campaignId: "camp-x" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "alpha bravo charlie group", postedAt: t, campaignId: "camp-x" },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "delta echo foxtrot golf", postedAt: t, campaignId: "camp-x" },
    ];

    await matchByCaption(store.userId);

    // Time-only is no longer enough to backfill — nothing linked.
    expect(store.backfilled).toHaveLength(0);
  });

  it("phase-3 backfill REJECTS a post from a different campaign even on a caption match", async () => {
    const t = new Date("2026-01-01T12:00:00Z");
    store.existingGroups = [
      {
        id: "uv-existing",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "cross campaign backfill caption", postedAt: t, campaignId: "phrasly" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "cross campaign backfill caption", postedAt: t, campaignId: "phrasly" },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "cross campaign backfill caption", postedAt: t, campaignId: "liftoff" },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });

  it("phase-3 backfill still accepts a hash-corroborated match across far-apart times", async () => {
    store.existingGroups = [
      {
        id: "uv-existing",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: "one", postedAt: new Date("2026-01-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false, campaignId: "camp-x" },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: "two", postedAt: new Date("2026-01-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false, campaignId: "camp-x" },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "three", postedAt: new Date("2026-03-01T12:00:00Z"), hashValue: HASH_A, hashFailed: false, campaignId: "camp-x" },
    ];

    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(1);
    expect(store.backfilled[0].platformPostId).toBe("yt");
  });
});

describe("matchByCaption — phase 3: newcomer vs newcomer in ONE pass", () => {
  // Two posts backfilled into the same group in one pass become members
  // together, so every veto that holds newcomer-vs-member must hold between
  // the two newcomers too. The newcomers never match EACH OTHER (phase 1
  // would pair them first): yt matches ig on caption, fb matches tt on hash.
  const t = new Date("2026-01-01T12:00:00Z");
  const group = () => [
    {
      id: "uv-1",
      members: [
        { id: "ig", platform: "INSTAGRAM" as const, accountId: "a-ig", caption: "alpha bravo charlie delta", postedAt: t, hashValue: HASH_A, hashFailed: false },
        { id: "tt", platform: "TIKTOK" as const, accountId: "a-tt", caption: "kilo lima mike november", postedAt: t, hashValue: HASH_B, hashFailed: false },
      ],
    },
  ];
  const yt = (extra: Partial<PostSeed> = {}): PostSeed => ({
    id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: "alpha bravo charlie delta", postedAt: new Date("2026-02-01T12:00:00Z"), ...extra,
  });
  const fb = (extra: Partial<PostSeed> = {}): PostSeed => ({
    id: "fb", platform: "FACEBOOK", accountId: "a-fb", caption: "oscar papa quebec romeo", postedAt: new Date("2026-03-01T12:00:00Z"), hashValue: HASH_B, hashFailed: false, ...extra,
  });
  const joined = () => store.backfilled.filter((b) => b.groupId === "uv-1").map((b) => b.platformPostId).sort();

  it("CONTROL: two clean newcomers both join the group in one pass", async () => {
    store.existingGroups = group();
    store.posts = [yt(), fb()];
    await matchByCaption(store.userId);
    expect(store.groups).toHaveLength(0); // the newcomers never paired with each other
    expect(joined()).toEqual(["fb", "yt"]);
  });

  it("two newcomers with a MatchExclusion between them never land in one group in one pass", async () => {
    store.existingGroups = group();
    store.posts = [yt(), fb()];
    store.exclusions = [{ platformPostIdA: "fb", platformPostIdB: "yt" }];
    await matchByCaption(store.userId);
    expect(joined()).toHaveLength(1);
  });

  it("two newcomers with CONFLICTING brand-locked overrides never land in one group", async () => {
    // Two distinct brand decisions (different amounts) — group pay would
    // shadow one of them.
    store.existingGroups = group();
    store.posts = [
      yt({ manualEarningsOverride: 40, overrideSource: "BRAND" }),
      fb({ manualEarningsOverride: 55, overrideSource: "BRAND" }),
    ];
    await matchByCaption(store.userId);
    expect(joined()).toHaveLength(1);
  });

  it("a brand-locked newcomer and a marked-irrelevant newcomer never land in one group", async () => {
    store.existingGroups = group();
    store.posts = [
      yt({ manualEarningsOverride: 40, overrideSource: "BRAND" }),
      fb({ markedIrrelevantAt: new Date("2026-06-01T00:00:00Z") }),
    ];
    await matchByCaption(store.userId);
    expect(joined()).toHaveLength(1);
  });
});

describe("matchByCaption — brand-lock money-safety (F3)", () => {
  // A brand-locked video pays the brand's amount via the group's `.some()`
  // rule. If the fuzzy matcher folds a creator-dirtied sibling (irrelevant /
  // excluded / self-overridden) into that group, the group's pay flips and the
  // brand's amount is erased. The matcher must SKIP those unsafe joins — in
  // BOTH phase-2 (new group) and phase-3 (backfill into an existing group) —
  // while still auto-grouping genuinely CLEAN reposts.
  const t = new Date("2026-01-01T12:00:00Z");
  const IRR = new Date("2026-06-01T00:00:00Z");
  const CAPTION = "brand locked money safety shared caption";
  const BRAND = { manualEarningsOverride: 42.5, overrideSource: "BRAND" };

  it("phase-2 does NOT create a group pairing a brand-locked post with a marked-irrelevant one", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, ...BRAND },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t, markedIrrelevantAt: IRR },
    ];
    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(store.groups).toHaveLength(0);
  });

  it("phase-2 does NOT create a group pairing a brand-locked post with an EXCLUDED one", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, ...BRAND },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t, excludeFromEarnings: true },
    ];
    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("phase-2 does NOT create a group pairing a brand-locked post with a SELF-override one", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, ...BRAND },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t, manualEarningsOverride: 5, overrideSource: "SELF" },
    ];
    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("phase-2 STILL groups a brand-locked post with a CLEAN repost (no over-blocking)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, ...BRAND },
      { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t },
    ];
    const result = await matchByCaption(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.groups[0].postIds.sort()).toEqual(["ig", "tt"]);
  });

  it("phase-3 backfill does NOT add a marked-irrelevant post into a brand-locked group", async () => {
    store.existingGroups = [
      {
        id: "uv-locked",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, campaignId: "camp-x", ...BRAND },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t, campaignId: "camp-x", ...BRAND },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: CAPTION, postedAt: t, campaignId: "camp-x", markedIrrelevantAt: IRR },
    ];
    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });

  it("phase-3 backfill does NOT add an EXCLUDED-from-earnings post into a brand-locked group", async () => {
    store.existingGroups = [
      {
        id: "uv-locked",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, campaignId: "camp-x", ...BRAND },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t, campaignId: "camp-x", ...BRAND },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: CAPTION, postedAt: t, campaignId: "camp-x", excludeFromEarnings: true },
    ];
    await matchByCaption(store.userId);
    expect(store.backfilled).toHaveLength(0);
  });

  it("phase-3 backfill STILL adds a CLEAN post into a brand-locked group", async () => {
    store.existingGroups = [
      {
        id: "uv-locked",
        members: [
          { id: "ig", platform: "INSTAGRAM", accountId: "a-ig", caption: CAPTION, postedAt: t, campaignId: "camp-x", ...BRAND },
          { id: "tt", platform: "TIKTOK", accountId: "a-tt", caption: CAPTION, postedAt: t, campaignId: "camp-x", ...BRAND },
        ],
      },
    ];
    store.posts = [
      { id: "yt", platform: "YOUTUBE", accountId: "a-yt", caption: CAPTION, postedAt: t, campaignId: "camp-x" },
    ];
    await matchByCaption(store.userId);
    expect(store.backfilled).toEqual([
      { groupId: "uv-locked", platformPostId: "yt" },
    ]);
  });
});
