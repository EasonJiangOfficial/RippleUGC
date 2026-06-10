/**
 * Tests for GET /api/unified-videos/unmatched.
 *
 * REGRESSION: this endpoint must return YouTube posts (not just IG/TikTok)
 * and must scope to the requested campaign so one campaign's panel never
 * shows another campaign's — or an unattached account's — orphan posts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface PostRow {
  id: string;
  platform: Platform;
  mediaType: string;
  userId: string;
  campaignId: string | null;
  linked: boolean;
  username: string;
}

const store = vi.hoisted(() => ({
  userId: "user-1",
  posts: [] as PostRow[],
  sessionUserId: "user-1" as string | null,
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

function applyWhere(p: PostRow, where: any): boolean {
  if (where.connectedAccount?.userId && p.userId !== where.connectedAccount.userId)
    return false;
  if (
    where.connectedAccount?.campaignId !== undefined &&
    p.campaignId !== where.connectedAccount.campaignId
  )
    return false;
  if (where.mediaType?.in && !where.mediaType.in.includes(p.mediaType))
    return false;
  if (where.unifiedVideoLink === null && p.linked) return false;
  // Optional platform filter — the missing-platform picker passes one.
  if (where.platform !== undefined && p.platform !== where.platform)
    return false;
  return true;
}

vi.mock("@/lib/prisma", () => {
  const prisma = {
    platformPost: {
      count: async ({ where }: any) =>
        store.posts.filter((p) => applyWhere(p, where)).length,
      findMany: async ({ where, skip = 0, take = 50 }: any) =>
        store.posts
          .filter((p) => applyWhere(p, where))
          .slice(skip, skip + take)
          .map((p) => ({
            id: p.id,
            platform: p.platform,
            caption: null,
            mediaUrl: null,
            viewCount: 0,
            likeCount: 0,
            commentCount: 0,
            postedAt: new Date("2026-01-01T00:00:00Z"),
            connectedAccount: { username: p.username, platform: p.platform },
            hash: null,
          })),
    },
  };
  return { prisma };
});

import { GET } from "@/app/api/unified-videos/unmatched/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/unified-videos/unmatched${query}`);
}

function resetStore() {
  store.posts = [];
  store.sessionUserId = "user-1";
}

beforeEach(resetStore);

describe("GET /api/unified-videos/unmatched", () => {
  it("returns 401 when there is no session", async () => {
    store.sessionUserId = null;
    const res = await GET(makeReq());
    expect(res.status).toBe(401);
  });

  it("returns unmatched YouTube posts (not only IG / TikTok)", async () => {
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "yt-creator" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.total).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].platform).toBe("YOUTUBE");
  });

  it("returns unmatched posts from all 3 platforms together", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "ig" },
      { id: "tt", platform: "TIKTOK", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "tt" },
      { id: "yt", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "yt" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.total).toBe(3);
    expect(new Set(body.items.map((i: any) => i.platform))).toEqual(
      new Set(["INSTAGRAM", "TIKTOK", "YOUTUBE"]),
    );
  });

  it("excludes posts already linked to a unified group", async () => {
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: true, username: "yt" },
      { id: "yt2", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "yt" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe("yt2");
  });

  it("scopes to the requested campaign — other campaigns' posts are excluded", async () => {
    store.posts = [
      { id: "p1", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "p2", platform: "TIKTOK", mediaType: "VIDEO", userId: "user-1", campaignId: "c2", linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe("p1");
  });

  it("does NOT leak an unattached account's posts (campaignId=null) into a campaign panel", async () => {
    store.posts = [
      { id: "scoped", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "orphan", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: null, linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.items.map((i: any) => i.id)).toEqual(["scoped"]);
  });

  it("only returns video media types (skips IMAGE / CAROUSEL)", async () => {
    store.posts = [
      { id: "v", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "img", platform: "INSTAGRAM", mediaType: "IMAGE", userId: "user-1", campaignId: "c1", linked: false, username: "b" },
      { id: "car", platform: "INSTAGRAM", mediaType: "CAROUSEL", userId: "user-1", campaignId: "c1", linked: false, username: "c" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.items.map((i: any) => i.id)).toEqual(["v"]);
  });

  it("scopes to the session user — another user's posts never appear", async () => {
    store.posts = [
      { id: "mine", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "theirs", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-2", campaignId: "c1", linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.items.map((i: any) => i.id)).toEqual(["mine"]);
  });

  it("filters to a single platform when the platform query param is set", async () => {
    // The missing-platform picker requests one platform's unmatched posts.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "tt", platform: "TIKTOK", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "b" },
      { id: "yt", platform: "YOUTUBE", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "c" },
    ];
    const res = await GET(makeReq("?campaignId=c1&platform=YOUTUBE"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.items.map((i: any) => i.id)).toEqual(["yt"]);
  });

  it("accepts a lowercase platform query param", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "tt", platform: "TIKTOK", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1&platform=tiktok"));
    const body = await res.json();
    expect(body.items.map((i: any) => i.id)).toEqual(["tt"]);
  });

  it("accepts platform=FACEBOOK and filters to Facebook posts (FB is matchable)", async () => {
    // The Facebook column / placeholder picker requests ?platform=FACEBOOK —
    // it must filter, not 400 (FACEBOOK used to be rejected here).
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "fb", platform: "FACEBOOK", mediaType: "REEL", userId: "user-1", campaignId: "c1", linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1&platform=FACEBOOK"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.items.map((i: any) => i.id)).toEqual(["fb"]);
  });

  it("returns unmatched FACEBOOK posts in the unfiltered list", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "fb", platform: "FACEBOOK", mediaType: "REEL", userId: "user-1", campaignId: "c1", linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1"));
    const body = await res.json();
    expect(body.items.map((i: any) => i.id).sort()).toEqual(["fb", "ig"]);
  });

  it("rejects an invalid platform query param with 400 (fails closed, not open)", async () => {
    // An invalid platform must NOT be silently ignored — ignoring it would
    // widen the result from one platform to ALL, so the placeholder picker
    // would fail open and offer e.g. Instagram posts for a YouTube slot.
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
      { id: "tt", platform: "TIKTOK", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "b" },
    ];
    const res = await GET(makeReq("?campaignId=c1&platform=MYSPACE"));
    expect(res.status).toBe(400);
  });

  it("rejects an empty platform query param with 400", async () => {
    store.posts = [
      { id: "ig", platform: "INSTAGRAM", mediaType: "VIDEO", userId: "user-1", campaignId: "c1", linked: false, username: "a" },
    ];
    const res = await GET(makeReq("?campaignId=c1&platform="));
    // An explicitly-present but empty platform param is invalid input.
    expect(res.status).toBe(400);
  });
});
