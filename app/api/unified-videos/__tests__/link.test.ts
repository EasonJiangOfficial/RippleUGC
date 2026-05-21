/**
 * Tests for POST /api/unified-videos/[id]/link — adding a post to a group.
 *
 * REGRESSION: this route used to add a post with no platform check, so a
 * 2nd TikTok could be added to a group that already had one, breaking the
 * one-post-per-platform invariant. It must reject platform collisions and
 * never let a group exceed 3 posts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface UvRow {
  id: string;
  userId: string;
  linkPlatforms: Platform[];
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
      create: async ({ data }: any) => {
        store.createdLinks.push({
          unifiedVideoId: data.unifiedVideoId,
          platformPostId: data.platformPostId,
        });
        return { id: "new-link", ...data };
      },
    },
  };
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
});
