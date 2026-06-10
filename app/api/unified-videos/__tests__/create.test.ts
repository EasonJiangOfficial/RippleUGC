/**
 * Tests for POST /api/unified-videos/create — manual group creation.
 *
 * A unified group holds 2 to 4 posts, one per platform (IG / TikTok /
 * YouTube / Facebook). REGRESSION: this route used to be hardcoded to
 * exactly 2 posts and could not build a 3-platform group; FACEBOOK was
 * later promoted from "rejected with a 400" to a full matchable platform.
 *
 * The route also enforces, in this order:
 *  - every requested post exists and belongs to the session user;
 *  - every post is on a distinct platform;
 *  - no post is already in a group;
 *  - all posts belong to the SAME, non-null campaign (cross-campaign
 *    leakage guard — a UnifiedVideo only ever holds one campaign's posts);
 *  - a final transactional re-check that no post was claimed concurrently.
 *
 * A deliberate manual match is NOT blocked by a prior manual-unmatch
 * MatchExclusion — the user explicitly changed their mind. Instead, the
 * create transaction DELETES any MatchExclusion rows between the grouped
 * posts so the auto-matchers stop treating them as "must stay apart".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// All four Platform enum values are matchable — FACEBOOK joins groups like
// any other platform (see the dedicated tests below pinning the acceptance).
type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface PostRow {
  id: string;
  platform: Platform;
  userId: string;
  campaignId: string | null;
  linked: boolean;
  /** "Mark Irrelevant" stamp (brand lens) — drives group-wide propagation. */
  markedIrrelevantAt?: Date | null;
  markedIrrelevantBy?: string | null;
}

const store = vi.hoisted(() => ({
  posts: [] as PostRow[],
  sessionUserId: "user-1" as string | null,
  rateAllowed: true,
  // Canonical-sorted excluded pairs ("a:b"). A deliberate manual match
  // CLEARS any of these whose pair is fully inside the request, instead of
  // being blocked by them.
  exclusions: [] as { a: string; b: string }[],
  // Post ids claimed by a group at transaction time — simulates a
  // concurrent link/match that grabbed a post after the pre-checks.
  txClaimedPostIds: [] as string[],
  /** Captured irrelevant-flag propagation writes (tx platformPost.updateMany). */
  flagWrites: [] as { where: unknown; data: unknown }[],
  createdGroups: [] as {
    userId: string;
    postIds: string[];
    manualOverride: boolean[];
  }[],
  seq: 0,
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (!store.sessionUserId) {
      return {
        session: null,
        userId: null,
        error: new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        }),
      };
    }
    return { session: {}, userId: store.sessionUserId, error: null };
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: store.rateAllowed }),
}));

function keyOf(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

vi.mock("@/lib/prisma", () => {
  const prisma = {
    platformPost: {
      findMany: async ({ where }: any) =>
        store.posts
          .filter((p) => where.id.in.includes(p.id))
          .map((p) => ({
            id: p.id,
            platform: p.platform,
            connectedAccount: { userId: p.userId, campaignId: p.campaignId },
            unifiedVideoLink: p.linked ? { id: `link-${p.id}` } : null,
          })),
    },
    $transaction: async (fn: any) => {
      const tx = {
        // The FOR UPDATE candidate-row lock (serializes with mark-irrelevant).
        $queryRaw: async (_s: TemplateStringsArray, ids: string[]) =>
          store.posts
            .filter((x) => ids.includes(x.id))
            .map((x) => ({ id: x.id })),
        unifiedVideoLink: {
          findMany: async ({ where }: any) =>
            store.txClaimedPostIds
              .filter((id) => where.platformPostId.in.includes(id))
              .map((id) => ({ id: `claimed-${id}` })),
        },
        // The create transaction CLEARS exclusions between the grouped
        // posts — remove every stored exclusion whose canonical pair
        // matches one of the OR clauses.
        matchExclusion: {
          deleteMany: async ({ where }: any) => {
            const wanted = new Set(
              (where.OR ?? []).map((o: any) =>
                keyOf(o.platformPostIdA, o.platformPostIdB),
              ),
            );
            const before = store.exclusions.length;
            store.exclusions = store.exclusions.filter(
              (e) => !wanted.has(keyOf(e.a, e.b)),
            );
            return { count: before - store.exclusions.length };
          },
        },
        // The irrelevant-flag propagation reads the earliest stamp among
        // the grouped posts, then stamps the still-clean rows.
        platformPost: {
          findFirst: async ({ where }: any) => {
            const flagged = store.posts
              .filter(
                (x) =>
                  where.id.in.includes(x.id) && x.markedIrrelevantAt != null,
              )
              .sort(
                (a, b) =>
                  a.markedIrrelevantAt!.getTime() -
                  b.markedIrrelevantAt!.getTime(),
              );
            return flagged.length > 0
              ? {
                  markedIrrelevantAt: flagged[0].markedIrrelevantAt,
                  markedIrrelevantBy: flagged[0].markedIrrelevantBy ?? null,
                }
              : null;
          },
          updateMany: async ({ where, data }: any) => {
            store.flagWrites.push({ where, data });
            return { count: where.id.in.length };
          },
        },
        unifiedVideo: {
          create: async ({ data }: any) => {
            const id = `uv-${++store.seq}`;
            store.createdGroups.push({
              userId: data.userId,
              postIds: data.links.create.map((l: any) => l.platformPostId),
              manualOverride: data.links.create.map(
                (l: any) => !!l.manualOverride,
              ),
            });
            return { id, links: data.links.create };
          },
        },
      };
      return fn(tx);
    },
  };
  return { prisma };
});

import { POST } from "@/app/api/unified-videos/create/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/unified-videos/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function resetStore() {
  store.posts = [];
  store.sessionUserId = "user-1";
  store.rateAllowed = true;
  store.exclusions = [];
  store.flagWrites = [];
  store.txClaimedPostIds = [];
  store.createdGroups = [];
  store.seq = 0;
}

beforeEach(resetStore);

describe("POST /api/unified-videos/create", () => {
  it("returns 401 with no session", async () => {
    store.sessionUserId = null;
    const res = await POST(makeReq({ platformPostIds: ["a", "b"] }));
    expect(res.status).toBe(401);
  });

  it("returns 429 when rate-limited", async () => {
    store.rateAllowed = false;
    const res = await POST(makeReq({ platformPostIds: ["a", "b"] }));
    expect(res.status).toBe(429);
  });

  it("creates a 2-post group from one IG + one TikTok post", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "tt"]);
    // Manual creation marks every link as a manual override.
    expect(store.createdGroups[0].manualOverride).toEqual([true, true]);
  });

  it("creates a 2-post group from one IG + one YouTube post", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "yt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "yt"]);
  });

  it("creates a 3-post group from IG + TikTok + YouTube", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt", "yt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "tt", "yt"]);
  });

  it("creates a 4-post group from IG + TikTok + YouTube + Facebook", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", campaignId: "c1", linked: false },
      { id: "fb", platform: "FACEBOOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt", "yt", "fb"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["fb", "ig", "tt", "yt"]);
    expect(store.createdGroups[0].manualOverride).toEqual([true, true, true, true]);
  });

  it("rejects a single post (min 2 required)", async () => {
    const res = await POST(makeReq({ platformPostIds: ["ig"] }));
    expect(res.status).not.toBe(201);
  });

  it("rejects 5 posts (max 4 — one per platform)", async () => {
    const res = await POST(
      makeReq({ platformPostIds: ["a", "b", "c", "d", "e"] }),
    );
    expect(res.status).not.toBe(201);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("rejects duplicate post ids", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "ig"] }));
    expect(res.status).not.toBe(201);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 404 when a requested post does not exist", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "missing"] }));
    expect(res.status).toBe(404);
  });

  it("returns 404 when a post belongs to another user", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-2", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(404);
  });

  it("returns 400 when two posts share a platform (two TikToks)", async () => {
    store.posts = [
      { id: "tt1", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt2", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["tt1", "tt2"] }));
    expect(res.status).toBe(400);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 400 when a 3-post request has a platform collision (IG + TT + TT)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt2", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt1", "tt2"] }));
    expect(res.status).toBe(400);
  });

  // ── FACEBOOK is a full matchable platform ──
  // INVERTED PINS: these two tests used to assert "FACEBOOK → 400 not
  // matchable". Facebook now joins cross-platform groups exactly like
  // IG/TikTok/YouTube — the same scenarios must SUCCEED.

  it("accepts a FACEBOOK post in a 2-post group (FB is matchable)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "fb", platform: "FACEBOOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "fb"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["fb", "ig"]);
  });

  it("creates an all-distinct IG + TikTok + FACEBOOK group", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "fb", platform: "FACEBOOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt", "fb"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["fb", "ig", "tt"]);
  });

  it("returns 400 when a request holds two FACEBOOK posts (one per platform)", async () => {
    store.posts = [
      { id: "fb1", platform: "FACEBOOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "fb2", platform: "FACEBOOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["fb1", "fb2"] }));
    expect(res.status).toBe(400);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 409 when a post is already linked to a group", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: true },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  // ── Cross-campaign leakage guard ──

  it("returns 409 when posts belong to different campaigns", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c2", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 409 when any post has a null campaignId (unattached account)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: null, linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 409 in a 3-post request when one post is from another campaign", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", campaignId: "c2", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt", "yt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  // ── Manual-unmatch exclusion: a deliberate manual match CLEARS it ──

  it("re-matches a previously-unmatched pair and clears the exclusion", async () => {
    // The user once manually unmatched ig+tt (recording a MatchExclusion).
    // Re-selecting them and clicking match must SUCCEED — the user changed
    // their mind — and the create transaction must DELETE that exclusion so
    // the auto-matchers stop treating the pair as "must stay apart".
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    store.exclusions = [{ a: "ig", b: "tt" }];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "tt"]);
    // The exclusion between the grouped posts is gone.
    expect(store.exclusions).toHaveLength(0);
  });

  it("clears every relevant exclusion in a 3-post re-match", async () => {
    // All three pairs (ig+tt, ig+yt, tt+yt) were manually unmatched.
    // Re-matching all three must succeed and remove EVERY one of those
    // exclusion rows — never silently downgrade to a 2-post group.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", campaignId: "c1", linked: false },
    ];
    // Canonically sorted pairs across the full grouped set.
    store.exclusions = [
      { a: "ig", b: "tt" },
      { a: "ig", b: "yt" },
      { a: "tt", b: "yt" },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt", "yt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "tt", "yt"]);
    // Every pair-combination exclusion is cleared.
    expect(store.exclusions).toHaveLength(0);
  });

  it("leaves an UNRELATED exclusion intact when creating the group", async () => {
    // An exclusion on two posts that aren't both in the request must NOT be
    // deleted — only pairs fully inside the grouped set are cleared.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    store.exclusions = [{ a: "ig", b: "other-post" }];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    // ig↔other-post was not part of the grouped set — it survives.
    expect(store.exclusions).toEqual([{ a: "ig", b: "other-post" }]);
  });

  // ── Concurrent-claim guard (transactional re-check) ──

  it("returns 409 when a post is claimed concurrently between checks and the write", async () => {
    // Pre-checks see both posts unlinked, but a concurrent link/match
    // claims `tt` before the create transaction runs. The transactional
    // re-check catches it and returns 409 instead of an opaque 500 from
    // the UnifiedVideoLink.platformPostId unique constraint.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    store.txClaimedPostIds = ["tt"];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });
});

describe("POST /api/unified-videos/create — Mark Irrelevant propagation", () => {
  // The flag is GROUP-WIDE (brand lens). Creators can't see it, so the
  // creator route never blocks (unlike the brand matching routes' 400) —
  // grouping propagates the earliest stamp so brand-scoped stats can never
  // see a mixed group.
  it("grouping a FLAGGED post with a clean one stamps the clean member (201)", async () => {
    const at = new Date("2026-06-01T00:00:00Z");
    store.posts = [
      {
        id: "ig",
        platform: "INSTAGRAM",
        userId: "user-1",
        campaignId: "c1",
        linked: false,
        markedIrrelevantAt: at,
        markedIrrelevantBy: "brand-1",
      },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.flagWrites).toHaveLength(1);
    expect(store.flagWrites[0]).toMatchObject({
      where: { id: { in: ["ig", "tt"] }, markedIrrelevantAt: null },
      data: { markedIrrelevantAt: at, markedIrrelevantBy: "brand-1" },
    });
  });

  it("grouping clean posts writes no flags", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(201);
    expect(store.flagWrites).toHaveLength(0);
  });
});
