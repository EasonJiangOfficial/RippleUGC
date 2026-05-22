/**
 * Tests for POST /api/unified-videos/create — manual group creation.
 *
 * A unified group holds 2 or 3 posts, one per platform (IG / TikTok /
 * YouTube). REGRESSION: this route used to be hardcoded to exactly 2
 * posts and could not build a 3-platform group.
 *
 * The route also enforces, in this order:
 *  - every requested post exists and belongs to the session user;
 *  - every post is on a distinct platform;
 *  - no post is already in a group;
 *  - all posts belong to the SAME, non-null campaign (cross-campaign
 *    leakage guard — a UnifiedVideo only ever holds one campaign's posts);
 *  - no requested pair carries a manual-unmatch MatchExclusion;
 *  - a final transactional re-check that no post was claimed concurrently.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface PostRow {
  id: string;
  platform: Platform;
  userId: string;
  campaignId: string | null;
  linked: boolean;
}

const store = vi.hoisted(() => ({
  posts: [] as PostRow[],
  sessionUserId: "user-1" as string | null,
  rateAllowed: true,
  // Canonical-sorted excluded pairs ("a:b").
  exclusions: [] as { a: string; b: string }[],
  // Post ids claimed by a group at transaction time — simulates a
  // concurrent link/match that grabbed a post after the pre-checks.
  txClaimedPostIds: [] as string[],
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
    matchExclusion: {
      findFirst: async ({ where }: any) => {
        const wanted = new Set(
          (where.OR ?? []).map((o: any) =>
            keyOf(o.platformPostIdA, o.platformPostIdB),
          ),
        );
        const hit = store.exclusions.find((e) => wanted.has(keyOf(e.a, e.b)));
        return hit ? { id: "ex" } : null;
      },
    },
    $transaction: async (fn: any) => {
      const tx = {
        unifiedVideoLink: {
          findMany: async ({ where }: any) =>
            store.txClaimedPostIds
              .filter((id) => where.platformPostId.in.includes(id))
              .map((id) => ({ id: `claimed-${id}` })),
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

  it("rejects a single post (min 2 required)", async () => {
    const res = await POST(makeReq({ platformPostIds: ["ig"] }));
    expect(res.status).not.toBe(201);
  });

  it("rejects 4 posts (max 3 — one per platform)", async () => {
    const res = await POST(
      makeReq({ platformPostIds: ["a", "b", "c", "d"] }),
    );
    expect(res.status).not.toBe(201);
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

  // ── Manual-unmatch exclusion guard ──

  it("returns 409 when the requested pair was manually unmatched", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    store.exclusions = [{ a: "ig", b: "tt" }];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 409 in a 3-post request when ANY pair carries an exclusion", async () => {
    // ig+yt was manually unmatched — the whole 3-post create is rejected,
    // not silently downgraded to a 2-post {ig,tt} group.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", campaignId: "c1", linked: false },
    ];
    store.exclusions = [{ a: "ig", b: "yt" }];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt", "yt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("still creates the group when an UNRELATED pair is excluded", async () => {
    // An exclusion on two posts that aren't both in the request is ignored.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", campaignId: "c1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", campaignId: "c1", linked: false },
    ];
    store.exclusions = [{ a: "ig", b: "other-post" }];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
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
