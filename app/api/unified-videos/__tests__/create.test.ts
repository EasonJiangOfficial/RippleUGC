/**
 * Tests for POST /api/unified-videos/create — manual group creation.
 *
 * A unified group holds 2 or 3 posts, one per platform (IG / TikTok /
 * YouTube). REGRESSION: this route used to be hardcoded to exactly 2
 * posts and could not build a 3-platform group.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface PostRow {
  id: string;
  platform: Platform;
  userId: string;
  linked: boolean;
}

const store = vi.hoisted(() => ({
  posts: [] as PostRow[],
  sessionUserId: "user-1" as string | null,
  rateAllowed: true,
  createdGroups: [] as { userId: string; postIds: string[]; manualOverride: boolean[] }[],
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

vi.mock("@/lib/prisma", () => {
  const prisma = {
    platformPost: {
      findMany: async ({ where }: any) =>
        store.posts
          .filter((p) => where.id.in.includes(p.id))
          .map((p) => ({
            id: p.id,
            platform: p.platform,
            connectedAccount: { userId: p.userId },
            unifiedVideoLink: p.linked ? { id: `link-${p.id}` } : null,
          })),
    },
    $transaction: async (fn: any) => {
      const tx = {
        unifiedVideo: {
          create: async ({ data }: any) => {
            const id = `uv-${++store.seq}`;
            store.createdGroups.push({
              userId: data.userId,
              postIds: data.links.create.map((l: any) => l.platformPostId),
              manualOverride: data.links.create.map((l: any) => !!l.manualOverride),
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
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", linked: false },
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
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "yt"] }));
    expect(res.status).toBe(201);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "yt"]);
  });

  it("creates a 3-post group from IG + TikTok + YouTube", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-1", linked: false },
      { id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false },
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
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "ig"] }));
    expect(res.status).not.toBe(201);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 404 when a requested post does not exist", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "missing"] }));
    expect(res.status).toBe(404);
  });

  it("returns 404 when a post belongs to another user", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
      { id: "tt", platform: "TIKTOK", userId: "user-2", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(404);
  });

  it("returns 400 when two posts share a platform (two TikToks)", async () => {
    store.posts = [
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
      { id: "tt2", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["tt1", "tt2"] }));
    expect(res.status).toBe(400);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 400 when a 3-post request has a platform collision (IG + TT + TT)", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: false },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
      { id: "tt2", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt1", "tt2"] }));
    expect(res.status).toBe(400);
  });

  it("returns 409 when a post is already linked to a group", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", userId: "user-1", linked: true },
      { id: "tt", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }));
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });
});
