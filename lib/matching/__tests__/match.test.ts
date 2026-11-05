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
  /** Brand-lock money-safety flags (F3). Default: clean/unlocked. */
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
  excludeFromEarnings?: boolean;
}

/** Brand-lock flags of a seed (override + exclusion; irrelevance is in postFlags). */
function brandFlagsOf(id: string): {
  manualEarningsOverride: number | null;
  overrideSource: string | null;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
} {
  const seed = store.hashes.find((h) => h.platformPostId === id);
  const flag = store.postFlags[id] ?? { at: null, by: null };
  return {
    manualEarningsOverride: seed?.manualEarningsOverride ?? null,
    overrideSource: seed?.overrideSource ?? null,
    excludeFromEarnings: seed?.excludeFromEarnings ?? false,
    markedIrrelevantAt: flag.at,
  };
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
  /** Persisted UnifiedVideo rows — only needed by tests that hit the
   * cross-group merge path (its SELECT ... FOR UPDATE reads these). */
  groups: [] as { id: string; userId: string }[],
  /** markedIrrelevantAt/By per PlatformPost (null/absent = relevant). */
  postFlags: {} as Record<string, { at: Date | null; by: string | null }>,
  /**
   * platformPostIds whose PlatformPostHash row is simulated as deleted between
   * Prisma's parent-row query and its relation query — the concurrent
   * OAuth-churn race that used to throw "Inconsistent query result".
   */
  hashRowsDeletedMidQuery: [] as string[],
  /** Every id array passed to the FOR UPDATE lock query, in call order. */
  lockCalls: [] as string[][],
  /** Test hook fired when the lock is taken — simulates a concurrent
   * writer committing while the merge waited on the row locks. */
  onLock: null as ((ids: string[]) => void) | null,
  groupSeq: 0,
  linkSeq: 0,
  /** Post ids a CONCURRENT pass already linked: any link write for one of
   * them fails with P2002, as UnifiedVideoLink.platformPostId is unique. */
  taken: new Set<string>(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, any> = {
    // Interactive transaction — the merge helper re-verifies invariants and
    // writes inside prisma.$transaction(async (tx) => ...). The mock just
    // hands the same client back (no real isolation needed for these tests).
    $transaction: async (arg: any) =>
      typeof arg === "function" ? arg(prisma) : Promise.all(arg),
    // The only raw query in match.ts is the two-group SELECT ... FOR UPDATE
    // (sorted ids via = ANY($1)). values[0] is the sorted id array.
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const ids = values[0] as string[];
      store.lockCalls.push([...ids]);
      store.onLock?.(ids);
      return store.groups
        .filter((g) => ids.includes(g.id))
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((g) => ({ id: g.id, userId: g.userId }));
    },
    connectedAccount: {
      // Step 1 of matchByHash's race-proof load: the user's accounts, fetched
      // WITHOUT a relation join so no required relation can vanish mid-query.
      findMany: async () => {
        const seen = new Map<
          string,
          { id: string; platform: Platform; campaignId: string | null }
        >();
        for (const h of store.hashes) {
          if (!seen.has(h.accountId)) {
            seen.set(h.accountId, {
              id: h.accountId,
              platform: h.platform,
              campaignId: campaignOf(h),
            });
          }
        }
        return [...seen.values()];
      },
    },
    platformPost: {
      findMany: async ({ where }: any) => {
        // Brand-lock guard (F3): the add-to-group branches re-read a group's
        // current member flags before adding a free post.
        if (where.unifiedVideoLink?.unifiedVideoId) {
          const uvId = where.unifiedVideoLink.unifiedVideoId;
          return store.links
            .filter((l) => l.unifiedVideoId === uvId)
            .map((l) => brandFlagsOf(l.platformPostId));
        }
        // Step 2 of matchByHash's load: hash-bearing posts for the user's
        // accounts. `hash` is an OPTIONAL relation here, so Prisma returns
        // null (rather than throwing "Inconsistent query result") when the
        // row disappears between round-trips — `store.hashRowsDeletedMidQuery`
        // simulates exactly that race.
        const accountIds: string[] = where.connectedAccountId?.in ?? [];
        return store.hashes
          .filter((h) => accountIds.includes(h.accountId))
          .map((h) => ({
            id: h.platformPostId,
            platform: h.platform,
            facebookCrosspostTargetId: null,
            connectedAccountId: h.accountId,
            unifiedVideoLink:
              store.links.find((l) => l.platformPostId === h.platformPostId) ??
              null,
            ...brandFlagsOf(h.platformPostId),
            hash: store.hashRowsDeletedMidQuery.includes(h.platformPostId)
              ? null
              : { id: `hash-${h.platformPostId}`, hashValue: h.hashValue },
          }));
      },
      // Flag-union propagation: stamps only rows still NULL (where
      // markedIrrelevantAt: null) — flagged members keep their own stamp.
      updateMany: async ({ where, data }: any) => {
        const ids: string[] = where.id?.in ?? [];
        let count = 0;
        for (const id of ids) {
          const current = store.postFlags[id] ?? { at: null, by: null };
          if (where.markedIrrelevantAt === null && current.at !== null) {
            continue;
          }
          store.postFlags[id] = {
            at: data.markedIrrelevantAt ?? null,
            by: data.markedIrrelevantBy ?? null,
          };
          count++;
        }
        return { count };
      },
    },
    // NOTE: `platformPostHash.findMany` is deliberately absent. matchByHash no
    // longer queries from the hash side — doing so forced Prisma to load the
    // REQUIRED `platformPost` relation, which THROWS (rather than returning
    // null) if the row vanishes between round-trips. If a future change
    // reintroduces that query, this mock's absence makes it fail loudly here
    // instead of silently regressing in production.
    matchExclusion: {
      findMany: async () => store.exclusions,
    },
    unifiedVideoLink: {
      count: async ({ where }: any) =>
        store.links.filter((l) => l.unifiedVideoId === where.unifiedVideoId)
          .length,
      // Three callers query group links: groupAcceptsPlatform() selects each
      // linked post's platform; groupHasExclusion() selects each link's
      // platformPostId; mergeGroupsUnderLock() re-reads BOTH groups' links
      // (where unifiedVideoId: { in }) with manualOverride + platform +
      // campaign + irrelevant flags. Return the union shape — Prisma
      // `select` would narrow, but a test double can safely over-return.
      findMany: async ({ where }: any) => {
        const uv = where.unifiedVideoId;
        const groupIds: string[] = typeof uv === "string" ? [uv] : uv.in;
        return store.links
          .filter((l) => groupIds.includes(l.unifiedVideoId))
          .map((l) => {
            const seed = store.hashes.find(
              (h) => h.platformPostId === l.platformPostId,
            );
            const flag = store.postFlags[l.platformPostId] ?? {
              at: null,
              by: null,
            };
            return {
              unifiedVideoId: l.unifiedVideoId,
              platformPostId: l.platformPostId,
              manualOverride: l.manualOverride,
              platformPost: {
                platform: seed?.platform ?? "INSTAGRAM",
                markedIrrelevantAt: flag.at,
                markedIrrelevantBy: flag.by,
                manualEarningsOverride: seed?.manualEarningsOverride ?? null,
                overrideSource: seed?.overrideSource ?? null,
                excludeFromEarnings: seed?.excludeFromEarnings ?? false,
                connectedAccount: {
                  campaignId: seed ? campaignOf(seed) : "campaign-default",
                },
              },
            };
          });
      },
      // Merge repoint: moves every link of the absorbed group to the keeper.
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        store.links = store.links.map((l) => {
          if (l.unifiedVideoId !== where.unifiedVideoId) return l;
          count++;
          return { ...l, unifiedVideoId: data.unifiedVideoId };
        });
        return { count };
      },
      create: async ({ data }: any) => {
        if (store.taken.has(data.platformPostId)) {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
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
        if (data.links.create.some((l: any) => store.taken.has(l.platformPostId))) {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
        const id = `uv-${++store.groupSeq}`;
        store.groups.push({ id, userId: data.userId ?? store.userId });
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
      // Merge cleanup: drops the emptied group row (links were repointed
      // first; any straggler link mirrors the schema's onDelete: Cascade).
      delete: async ({ where }: any) => {
        store.groups = store.groups.filter((g) => g.id !== where.id);
        store.links = store.links.filter(
          (l) => l.unifiedVideoId !== where.id,
        );
        return { id: where.id };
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
  store.groups = [];
  store.postFlags = {};
  store.hashRowsDeletedMidQuery = [];
  store.lockCalls = [];
  store.onLock = null;
  store.groupSeq = 0;
  store.linkSeq = 0;
  store.taken = new Set();
}

beforeEach(resetStore);

describe("matchByHash — concurrent-delete race (prod 2026-07-18)", () => {
  // The production failure this guards:
  //
  //   Invalid `prisma.platformPostHash.findMany()` invocation in
  //   /app/lib/matching/match.ts:43:48
  //   Inconsistent query result: Field platformPost is required to return
  //   data, got `null` instead.
  //
  // job `match-after-oauth`, which runs moments after an OAuth connect —
  // exactly when ConnectedAccount rows and their cascade-deleted
  // PlatformPost/PlatformPostHash children are churning. Prisma resolves a
  // relation in a SECOND round-trip and THROWS (not null) when a REQUIRED
  // relation's row disappeared in between. A read-only production check on
  // 2026-07-26 found ZERO orphaned PlatformPostHash rows, confirming a race
  // rather than corrupt data — so the fix is to stop loading any required
  // relation, not to clean up data or retry.
  it("a hash row deleted mid-query is SKIPPED, not thrown on", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
    ];
    // The YouTube post's hash row vanishes between the two round-trips.
    store.hashRowsDeletedMidQuery = ["yt"];

    const result = await matchByHash(store.userId);

    // No throw, and the two surviving posts still group normally.
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
    expect(store.links.map((l) => l.platformPostId).sort()).toEqual([
      "ig",
      "tt",
    ]);
  });

  it("returns a clean zero result when the user has no connected accounts", async () => {
    store.hashes = [];
    const result = await matchByHash(store.userId);
    expect(result).toEqual({
      groupsCreated: 0,
      linksCreated: 0,
      groupsMerged: 0,
    });
  });
});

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

  it("GROUPS a no-deal post with a deal post (no deal fits any deal)", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(1);
  });

  it("does NOT add a free cross-campaign post into an existing group", async () => {
    // (unchanged rule: deal A vs deal B never groups)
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

describe("matchByHash — the no-deal rule (deal-rule.ts)", () => {
  // A no-deal post groups with a no-deal post AND with a deal post, on the
  // same hash threshold. Only two DIFFERENT deals never group.
  it("groups an IG + TikTok pair whose accounts are BOTH on no deal", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.links.map((l) => l.platformPostId).sort()).toEqual(["ig", "tt"]);
  });

  it("uses the SAME threshold: far-apart no-deal hashes stay apart", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: FAR, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("adds a free no-deal post into an all-no-deal group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.links.some((l) => l.unifiedVideoId === "g1" && l.platformPostId === "tt")).toBe(true);
  });

  it("ADDS a free no-deal post into a deal group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.links.some((l) => l.unifiedVideoId === "g1" && l.platformPostId === "tt")).toBe(true);
  });

  it("does NOT add a deal-B post through a no-deal member into a deal-A group", async () => {
    // g1 = ig (camp-x) + yt (no deal). tt (camp-y) hash-matches yt — the pair
    // is fine, but the group would then hold camp-x AND camp-y.
    store.hashes = [
      { platformPostId: "ig", hashValue: FAR, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-y" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "yt", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(0);
    expect(store.links.some((l) => l.platformPostId === "tt")).toBe(false);
  });

  it("STILL adds a same-deal post through a no-deal member into that deal's group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: FAR, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "yt", manualOverride: false },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.links.some((l) => l.unifiedVideoId === "g1" && l.platformPostId === "tt")).toBe(true);
  });

  it("a manual unmatch between a no-deal post and a deal post still holds", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
    ];
    store.exclusions = [{ platformPostIdA: "ig", platformPostIdB: "tt" }];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("a manualOverride link still vetoes auto-adds into a no-deal group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: true },
    ];

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(0);
  });

  it("the brand-lock veto still holds between a deal post and a no-deal post", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x", manualEarningsOverride: 42.5, overrideSource: "BRAND" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null, excludeFromEarnings: true },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("MERGES two all-no-deal groups into one 4-platform group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: null },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt", campaignId: null },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb", campaignId: null },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);
    expect(result.groupsMerged).toBe(1);
    expect(store.links.every((l) => l.unifiedVideoId === "g1")).toBe(true);
    expect(store.groups.map((g) => g.id)).toEqual(["g1"]);
  });
});

describe("matchByHash — a concurrent pass for the same user", () => {
  it("a new pair a concurrent pass already linked is skipped, and the scan goes on", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: FAR, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: FAR, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.taken = new Set(["tt"]); // the other pass grouped tt first

    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(store.links.map((l) => l.platformPostId).sort()).toEqual(["fb", "yt"]);
  });

  it("an add a concurrent pass already made is skipped, and the scan goes on", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: FAR, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: FAR, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
    ];
    store.taken = new Set(["tt"]);

    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(2); // the yt+fb pair, not tt
    expect(store.links.some((l) => l.platformPostId === "tt")).toBe(false);
  });
});

describe("matchByHash — cross-group merge", () => {
  // After Facebook matching, hash pairing can persist two 2-platform groups
  // for the SAME video (e.g. IG+TikTok and YouTube+Facebook). The worker
  // runs the hash matcher before the caption matcher and both skip
  // already-linked posts, so the hash matcher itself must merge disjoint
  // persisted groups — under row locks, re-verifying every invariant.

  it("merges two disjoint 2-platform groups into one 4-platform group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(1);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
    // All four links repointed into the surviving group ...
    expect(store.links).toHaveLength(4);
    expect(store.links.every((l) => l.unifiedVideoId === "g1")).toBe(true);
    expect(store.links.map((l) => l.platformPostId).sort()).toEqual([
      "fb", "ig", "tt", "yt",
    ]);
    // ... and the emptied g2 row is deleted.
    expect(store.groups.map((g) => g.id)).toEqual(["g1"]);
    // Exactly ONE merge transaction ran: the in-memory repoint makes every
    // later pair (ig↔fb, tt↔yt, ...) hit the "already same group" branch.
    expect(store.lockCalls).toHaveLength(1);
  });

  it("locks both group rows in sorted-id order regardless of which side survives", async () => {
    // Survivor (linkA's group) has the LARGER id — the lock order must still
    // be ascending by id, never keep-then-merge (deadlock discipline).
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g9", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
    ];
    store.groups = [
      { id: "g9", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(1);
    expect(store.lockCalls).toEqual([["g2", "g9"]]);
    // g9 (the matched pair's `a` side) survives; g2 is absorbed + deleted.
    expect(store.links.every((l) => l.unifiedVideoId === "g9")).toBe(true);
    expect(store.groups.map((g) => g.id)).toEqual(["g9"]);
  });

  it("does NOT merge groups whose platform sets collide", async () => {
    // g1 = IG+TikTok, g2 = YouTube+TikTok — the TikTok slot collides, so a
    // merge would put two TikToks in one group. Every cross-group hash pair
    // (ig↔yt, tt1↔yt, ig↔tt2) must leave both groups untouched.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt1", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt1" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "tt2", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt2" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt1", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "tt2", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(
      store.links.filter((l) => l.unifiedVideoId === "g1").map((l) => l.platformPostId).sort(),
    ).toEqual(["ig", "tt1"]);
    expect(
      store.links.filter((l) => l.unifiedVideoId === "g2").map((l) => l.platformPostId).sort(),
    ).toEqual(["tt2", "yt"]);
  });

  it("does NOT merge when the combined group would exceed 4 links", async () => {
    // g1 = IG+TT+YT (3), g2 = FB+IG2 (2) → 5 combined. The ig↔fb pair
    // hash-matches across the groups, but the union breaks the 4-cap.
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
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
      { id: "L4", unifiedVideoId: "g2", platformPostId: "ig2", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(store.links.filter((l) => l.unifiedVideoId === "g1")).toHaveLength(3);
    expect(store.links.filter((l) => l.unifiedVideoId === "g2")).toHaveLength(2);
  });

  it("does NOT merge when any member of the other group is from a different campaign", async () => {
    // The matched pair ig↔tt shares camp-x, but g2 also holds a (corrupt/
    // legacy) YouTube member from camp-y. The same-campaign rule must hold
    // for EVERY member of both groups, not just the matched pair.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
      { platformPostId: "yt", hashValue: FAR, platform: "YOUTUBE", accountId: "a-yt", campaignId: "camp-y" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g2", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(store.links.filter((l) => l.unifiedVideoId === "g1")).toHaveLength(1);
    expect(store.links.filter((l) => l.unifiedVideoId === "g2")).toHaveLength(2);
  });

  it("MERGES a deal group with a group holding a no-deal member (no deal fits any deal)", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: "camp-x" },
      { platformPostId: "yt", hashValue: FAR, platform: "YOUTUBE", accountId: "a-yt", campaignId: null },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g2", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(1);
    expect(store.groups.map((g) => g.id)).toEqual(["g1"]);
    expect(store.links.every((l) => l.unifiedVideoId === "g1")).toBe(true);
  });

  it("does NOT merge two groups whose no-deal members match but whose deals differ", async () => {
    // g1 = ig (camp-x) + tt (no deal); g2 = yt (camp-y) + fb (no deal). The
    // hash pair tt↔fb is fine on its own, but the union spans camp-x AND camp-y.
    store.hashes = [
      { platformPostId: "ig", hashValue: FAR, platform: "INSTAGRAM", accountId: "a-ig", campaignId: "camp-x" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", campaignId: null },
      { platformPostId: "yt", hashValue: FAR, platform: "YOUTUBE", accountId: "a-yt", campaignId: "camp-y" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb", campaignId: null },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
  });

  it("does NOT merge when a manual-unmatch exclusion exists between ANY cross-group pair", async () => {
    // ig↔yt is the hash-matched cross-group pair (no exclusion), but the
    // user manually unmatched tt (g1) from fb (g2). Merging would silently
    // reunite that unmatched pair inside one group — vetoed.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];
    store.exclusions = [{ platformPostIdA: "fb", platformPostIdB: "tt" }];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(store.links.filter((l) => l.unifiedVideoId === "g1")).toHaveLength(2);
    expect(store.links.filter((l) => l.unifiedVideoId === "g2")).toHaveLength(2);
  });

  it("does NOT merge when either group contains a manualOverride link", async () => {
    // The matched pair ig↔yt is auto on both sides, but g2's fb link was
    // manually curated. A merge MOVES every link of the absorbed group —
    // the auto-matcher must never touch a manually-curated link.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: true },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(
      store.links.find((l) => l.platformPostId === "fb")?.unifiedVideoId,
    ).toBe("g2");
  });

  it("does NOT merge groups belonging to different users", async () => {
    // Defense-in-depth: the locked group rows are the authority on
    // ownership — a foreign-user group never merges.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-2" },
    ];

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups).toHaveLength(2);
    expect(
      store.links.find((l) => l.platformPostId === "yt")?.unifiedVideoId,
    ).toBe("g2");
  });

  it("propagates the EARLIEST irrelevant stamp to all unflagged members on merge", async () => {
    const t1 = new Date("2026-01-01T00:00:00Z");
    const t2 = new Date("2026-02-01T00:00:00Z");
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];
    // ig flagged first (t1) in g1; fb flagged later (t2) in g2.
    store.postFlags = {
      ig: { at: t1, by: "brand-1" },
      fb: { at: t2, by: "brand-2" },
    };

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(1);
    // Unflagged members inherit the EARLIEST stamp ...
    expect(store.postFlags["tt"]).toEqual({ at: t1, by: "brand-1" });
    expect(store.postFlags["yt"]).toEqual({ at: t1, by: "brand-1" });
    // ... while already-flagged members keep their ORIGINAL stamps.
    expect(store.postFlags["ig"]).toEqual({ at: t1, by: "brand-1" });
    expect(store.postFlags["fb"]).toEqual({ at: t2, by: "brand-2" });
  });

  it("aborts when membership changed at lock time (invariants re-verified under the lock)", async () => {
    // The matcher's snapshot sees g1=IG+TT and g2=YT — mergeable. While the
    // merge waits on the row locks, a concurrent writer commits a 2nd
    // TikTok into g2. The under-lock re-read must see the collision and
    // abort without moving anything.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      // tt2's link row is injected by onLock (concurrent commit); FAR hash
      // keeps it out of the pairwise scan itself.
      { platformPostId: "tt2", hashValue: FAR, platform: "TIKTOK", accountId: "a-tt2" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];
    store.onLock = () => {
      store.links.push({
        id: "L9",
        unifiedVideoId: "g2",
        platformPostId: "tt2",
        manualOverride: false,
      });
      store.onLock = null; // the concurrent writer commits exactly once
    };

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    // Both groups intact — g2 simply has its concurrently-added member.
    expect(
      store.links.filter((l) => l.unifiedVideoId === "g1").map((l) => l.platformPostId).sort(),
    ).toEqual(["ig", "tt"]);
    expect(
      store.links.filter((l) => l.unifiedVideoId === "g2").map((l) => l.platformPostId).sort(),
    ).toEqual(["tt2", "yt"]);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
  });

  it("aborts cleanly when the other group was dissolved at lock time", async () => {
    // A concurrent unmatch dissolves g2 while the merge waits on the lock —
    // the lock query returns one row and the merge must no-op.
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig" },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
    ];
    store.groups = [
      { id: "g1", userId: "user-1" },
      { id: "g2", userId: "user-1" },
    ];
    store.onLock = () => {
      store.groups = store.groups.filter((g) => g.id !== "g2");
      store.links = store.links.filter((l) => l.unifiedVideoId !== "g2");
    };

    const result = await matchByHash(store.userId);

    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id)).toEqual(["g1"]);
    expect(store.links.map((l) => l.platformPostId)).toEqual(["ig"]);
  });
});

describe("matchByHash — brand-lock money-safety (F3)", () => {
  // A creator can mark/exclude a standalone repost, then let the hash matcher
  // group/merge it into a brand-locked video's group — the group's `.some()`
  // pay would then zero or shadow the brand's amount. The matcher must SKIP the
  // unsafe combination while still auto-matching CLEAN reposts.
  const IRR = new Date("2026-06-01T00:00:00Z");
  const BRAND = { manualEarningsOverride: 42.5, overrideSource: "BRAND" };

  it("does NOT create a new group pairing a brand-locked post with a marked-irrelevant one", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.postFlags = { tt: { at: IRR, by: "user-1" } };
    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
    expect(result.linksCreated).toBe(0);
    expect(store.links).toHaveLength(0);
  });

  it("does NOT create a new group pairing a brand-locked post with an EXCLUDED one", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", excludeFromEarnings: true },
    ];
    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("does NOT create a new group pairing a brand-locked post with a SELF-override one", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", manualEarningsOverride: 5, overrideSource: "SELF" },
    ];
    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(0);
  });

  it("STILL groups a brand-locked post with a CLEAN repost (no over-blocking)", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    const result = await matchByHash(store.userId);
    expect(result.groupsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
  });

  it("does NOT add a marked-irrelevant free post into a brand-locked group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.links = [{ id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false }];
    store.postFlags = { tt: { at: IRR, by: "user-1" } };
    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(0);
    expect(store.links.some((l) => l.platformPostId === "tt")).toBe(false);
  });

  it("STILL adds a CLEAN free post into a brand-locked group", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt" },
    ];
    store.links = [{ id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false }];
    const result = await matchByHash(store.userId);
    expect(result.linksCreated).toBe(1);
    expect(store.links.some((l) => l.unifiedVideoId === "g1" && l.platformPostId === "tt")).toBe(true);
  });

  it("does NOT merge a brand-locked group with a group holding a marked-irrelevant member", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", ...BRAND },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [{ id: "g1", userId: "user-1" }, { id: "g2", userId: "user-1" }];
    store.postFlags = { yt: { at: IRR, by: "user-1" } };
    const result = await matchByHash(store.userId);
    expect(result.groupsMerged).toBe(0);
    expect(store.groups.map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    // The irrelevant flag must NEVER have been spread onto a brand-locked member.
    expect(store.postFlags["ig"]?.at ?? null).toBeNull();
    expect(store.postFlags["tt"]?.at ?? null).toBeNull();
  });

  it("STILL merges a brand-locked group with a CLEAN group (legit cross-platform video)", async () => {
    store.hashes = [
      { platformPostId: "ig", hashValue: SAME, platform: "INSTAGRAM", accountId: "a-ig", ...BRAND },
      { platformPostId: "tt", hashValue: SAME, platform: "TIKTOK", accountId: "a-tt", ...BRAND },
      { platformPostId: "yt", hashValue: SAME, platform: "YOUTUBE", accountId: "a-yt" },
      { platformPostId: "fb", hashValue: SAME, platform: "FACEBOOK", accountId: "a-fb" },
    ];
    store.links = [
      { id: "L0", unifiedVideoId: "g1", platformPostId: "ig", manualOverride: false },
      { id: "L1", unifiedVideoId: "g1", platformPostId: "tt", manualOverride: false },
      { id: "L2", unifiedVideoId: "g2", platformPostId: "yt", manualOverride: false },
      { id: "L3", unifiedVideoId: "g2", platformPostId: "fb", manualOverride: false },
    ];
    store.groups = [{ id: "g1", userId: "user-1" }, { id: "g2", userId: "user-1" }];
    const result = await matchByHash(store.userId);
    expect(result.groupsMerged).toBe(1);
  });
});
