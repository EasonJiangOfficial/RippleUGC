/**
 * Tests for POST /api/unified-videos/[id]/link — adding a post to a group.
 *
 * REGRESSION: this route used to add a post with no platform check, so a
 * 2nd TikTok could be added to a group that already had one, breaking the
 * one-post-per-platform invariant. It must reject platform collisions and
 * never let a group exceed 3 posts.
 *
 * It also honors MatchExclusion: a post the user manually unmatched from a
 * group can't be re-added to it via the missing-platform picker.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface UvRow {
  id: string;
  userId: string;
  linkPlatforms: Platform[];
  // Post ids of the group's links, parallel to linkPlatforms. Lets a test
  // assert MatchExclusion lookups against concrete member ids.
  linkPostIds?: string[];
}
interface PostRow {
  id: string;
  platform: Platform;
  userId: string;
  linked: boolean;
}

const store = vi.hoisted(() => ({
  uvs: [] as UvRow[],
  posts: [] as PostRow[],
  sessionUserId: "user-1" as string | null,
  createdLinks: [] as { unifiedVideoId: string; platformPostId: string }[],
  // Canonical-sorted excluded pairs ("a:b") — the route's exclusion check
  // builds the same key, so a match here blocks the add with a 409.
  exclusions: [] as { a: string; b: string }[],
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

vi.mock("@/lib/prisma", () => {
  const prisma = {
    unifiedVideo: {
      findUnique: async ({ where }: any) => {
        const uv = store.uvs.find((u) => u.id === where.id);
        if (!uv) return null;
        return {
          id: uv.id,
          userId: uv.userId,
          links: uv.linkPlatforms.map((p, i) => ({
            id: `l-${uv.id}-${i}`,
            // The manual-link + exclusion checks read each link's
            // platformPostId — default to a stable synthetic id.
            platformPostId: uv.linkPostIds?.[i] ?? `member-${uv.id}-${i}`,
            // Audit P0-2: the manual-link route now reads the group's
            // campaign from each link's connectedAccount. All test fixtures
            // share campaign "camp-1" so the same-campaign rule passes.
            platformPost: {
              platform: p,
              connectedAccount: { campaignId: "camp-1" },
            },
          })),
        };
      },
    },
    platformPost: {
      findUnique: async ({ where }: any) => {
        const p = store.posts.find((x) => x.id === where.id);
        return p
          ? {
              id: p.id,
              platform: p.platform,
              connectedAccount: {
                userId: p.userId,
                campaignId: "camp-1",
              },
            }
          : null;
      },
    },
    unifiedVideoLink: {
      findUnique: async ({ where }: any) => {
        const p = store.posts.find((x) => x.id === where.platformPostId);
        return p?.linked ? { id: `existing-${p.id}` } : null;
      },
      // The transactional re-check loads the group's CURRENT links.
      findMany: async ({ where }: any) => {
        const uv = store.uvs.find((u) => u.id === where.unifiedVideoId);
        if (!uv) return [];
        return uv.linkPlatforms.map((p, i) => ({
          platformPostId: uv.linkPostIds?.[i] ?? `member-${uv.id}-${i}`,
          platformPost: { platform: p },
        }));
      },
      create: async ({ data }: any) => {
        store.createdLinks.push({
          unifiedVideoId: data.unifiedVideoId,
          platformPostId: data.platformPostId,
        });
        return { id: "new-link", ...data };
      },
    },
    matchExclusion: {
      // The route calls findFirst with { userId, OR: [{A,B}, ...] }. Return
      // the first stored exclusion whose canonical pair matches any clause.
      findFirst: async ({ where }: any) => {
        const clauses: { platformPostIdA: string; platformPostIdB: string }[] =
          where.OR ?? [];
        const hit = store.exclusions.find((e) =>
          clauses.some(
            (c) => c.platformPostIdA === e.a && c.platformPostIdB === e.b,
          ),
        );
        return hit ? { id: "excl", ...hit } : null;
      },
    },
  };
  // The route runs its final invariant re-check + link insert inside a
  // callback transaction. tx exposes the same surface the route touches.
  (prisma as any).$transaction = async (fn: any) =>
    fn({
      unifiedVideoLink: {
        findMany: prisma.unifiedVideoLink.findMany,
        findUnique: prisma.unifiedVideoLink.findUnique,
        create: prisma.unifiedVideoLink.create,
      },
      matchExclusion: { findFirst: prisma.matchExclusion.findFirst },
    });
  return { prisma };
});

import { POST } from "@/app/api/unified-videos/[id]/link/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/unified-videos/x/link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function resetStore() {
  store.uvs = [];
  store.posts = [];
  store.sessionUserId = "user-1";
  store.createdLinks = [];
  store.exclusions = [];
}

beforeEach(resetStore);

describe("POST /api/unified-videos/[id]/link", () => {
  it("returns 401 with no session", async () => {
    store.sessionUserId = null;
    const res = await POST(makeReq({ platformPostId: "p1" }), ctx("uv1"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when the group does not exist", async () => {
    const res = await POST(makeReq({ platformPostId: "p1" }), ctx("missing"));
    expect(res.status).toBe(404);
  });

  it("returns 404 when the group belongs to another user", async () => {
    store.uvs = [{ id: "uv1", userId: "user-2", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "p1", platform: "TIKTOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "p1" }), ctx("uv1"));
    expect(res.status).toBe(404);
  });

  it("adds a YouTube post to an existing IG+TikTok group (3rd platform)", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"] }];
    store.posts = [{ id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "yt" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([{ unifiedVideoId: "uv1", platformPostId: "yt" }]);
  });

  it("returns 409 when the group already has a post from that platform", async () => {
    // Group already has a TikTok post; adding a 2nd TikTok must be rejected.
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"] }];
    store.posts = [{ id: "tt2", platform: "TIKTOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "tt2" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 when the group is already full (3 posts)", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] },
    ];
    // A 4th post can never have a new platform, but assert the cap too.
    store.posts = [{ id: "x", platform: "INSTAGRAM", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "x" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 when the post is already linked elsewhere", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "tt", platform: "TIKTOK", userId: "user-1", linked: true }];
    const res = await POST(makeReq({ platformPostId: "tt" }), ctx("uv1"));
    expect(res.status).toBe(409);
  });

  it("returns 404 when the post belongs to another user", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "tt", platform: "TIKTOK", userId: "user-2", linked: false }];
    const res = await POST(makeReq({ platformPostId: "tt" }), ctx("uv1"));
    expect(res.status).toBe(404);
  });

  it("returns 409 when the post was manually unmatched from this group", async () => {
    // IG+TikTok group; member ids ig1/tt1. The user previously removed a
    // YouTube post yt1 from this group → MatchExclusion yt1↔ig1, yt1↔tt1.
    // Re-adding yt1 via the missing-platform picker must be rejected.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM", "TIKTOK"],
        linkPostIds: ["ig1", "tt1"],
      },
    ];
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", userId: "user-1", linked: false },
    ];
    // Canonically sorted: "ig1" < "yt1", "tt1" < "yt1".
    store.exclusions = [
      { a: "ig1", b: "yt1" },
      { a: "tt1", b: "yt1" },
    ];
    const res = await POST(makeReq({ platformPostId: "yt1" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("allows adding a post with no exclusion against the group's members", async () => {
    // Same group, but the only exclusion is against an UNRELATED post.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM", "TIKTOK"],
        linkPostIds: ["ig1", "tt1"],
      },
    ];
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", userId: "user-1", linked: false },
    ];
    store.exclusions = [{ a: "other1", b: "other2" }];
    const res = await POST(makeReq({ platformPostId: "yt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv1", platformPostId: "yt1" },
    ]);
  });
});
