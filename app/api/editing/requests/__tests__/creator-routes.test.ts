/**
 * GET + POST /api/editing/requests, against the ONE submit contract.
 *
 * The concerns under test, all of them the ones this port got wrong:
 *   - THE CONTRACT: the body the client sends is the body the route parses.
 *     A send used to 400 `NO_REFERENCE_VIDEO` for a reference already attached,
 *     because the two sides declared different shapes.
 *   - the GATE is an ASSIGNED EDITOR, not a plan tier and not a credit balance;
 *   - the CAMPAIGN is proven to be the creator's own BEFORE it scopes access,
 *     because the org is what picks which editor is notified;
 *   - a foreign `scheduledPostId` is DROPPED, not fatal;
 *   - a `videoId` that is not the creator's own is REFUSED, not silently
 *     dropped, and asset fields come from the `Video` row not the payload;
 *   - VIEW-AS: the data follows the ACTING creator, matching the page guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const H = vi.hoisted(() => {
  const state = {
    sessionUserId: "creator-1",
    actingUserId: "creator-1",
    hasAssignedEditor: true,
    campaigns: [{ id: "camp-1", brandId: "brand-1", userId: "creator-1" }],
    ownedPostIds: ["post-mine"],
    videos: [
      {
        id: "vid-1",
        userId: "creator-1",
        filename: "clip.mp4",
        storagePath: "videos/creator-1/clip.mp4",
        sizeBytes: BigInt(2048),
        mimeType: "video/mp4",
      },
    ],
  };

  const created: any[] = [];
  const notifications: any[] = [];

  const prismaMock: Record<string, any> = {
    editRequest: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: data.id ?? "new-req" };
      }),
    },
    video: {
      findMany: vi.fn(async ({ where }: { where: any }) =>
        state.videos.filter(
          (v) => where.id.in.includes(v.id) && v.userId === where.userId,
        ),
      ),
    },
    user: { findUnique: vi.fn(async () => ({ autoEditingEnabled: true })) },
    editorAssignment: {
      findFirst: vi.fn(async () =>
        state.hasAssignedEditor ? { editorUserId: "editor-1" } : null,
      ),
    },
    campaign: {
      findMany: vi.fn(async () =>
        state.campaigns.map((c) => ({
          ...c,
          name: "Camp",
          color: null,
          brand: null,
        })),
      ),
      findFirst: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        const hit = state.campaigns.find(
          (c) => c.id === where.id && c.userId === where.userId,
        );
        return hit ? { id: hit.id, brandId: hit.brandId } : null;
      }),
    },
    scheduledPost: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, any> }) =>
        where.userId === state.actingUserId &&
        state.ownedPostIds.includes(where.id)
          ? { id: where.id }
          : null,
      ),
    },
  };

  return { state, created, notifications, prismaMock };
});

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({
    session: { user: { id: H.state.sessionUserId } },
    userId: H.state.sessionUserId,
    error: null,
  }),
}));

vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: async () => ({
    actingUserId: H.state.actingUserId,
    sessionUserId: H.state.sessionUserId,
    scopeOrgId: null,
    impersonating: H.state.actingUserId !== H.state.sessionUserId,
    leaderId: null,
    error: null,
  }),
}));

vi.mock("@/lib/prisma", () => ({ prisma: H.prismaMock }));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: async () => ({
    allowed: H.state.hasAssignedEditor,
    hasAssignedEditor: H.state.hasAssignedEditor,
    editorName: H.state.hasAssignedEditor ? "Ed" : null,
    label: "Send clips to Ed",
  }),
}));

// The reference resolver runs an inline third-party scrape. Refusing every URL
// exercises the FALLBACK path, which is the one that must keep a send working
// when the scrape provider is down.
vi.mock("@/lib/posts/reference-from-url", () => ({
  resolvePublicCreatorVideoFromUrl: async () => {
    throw new Error("scrape unavailable");
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: async (p: unknown) => {
    H.notifications.push(p);
    return { ok: true };
  },
}));

import { GET, POST } from "@/app/api/editing/requests/route";

function jsonReq(body: unknown, method = "POST"): NextRequest {
  // A GET/HEAD Request may not carry a body.
  if (method === "GET" || method === "HEAD") {
    return new NextRequest("http://localhost/x", { method });
  }
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_BODY = {
  referenceUrl: "https://www.tiktok.com/@a/video/123",
  notes: "Hook first.",
  videoIds: ["vid-1"],
  clientKey: "submit-key-0001",
};

beforeEach(() => {
  H.state.sessionUserId = "creator-1";
  H.state.actingUserId = "creator-1";
  H.state.hasAssignedEditor = true;
  H.state.ownedPostIds = ["post-mine"];
  H.created.length = 0;
  H.notifications.length = 0;
  H.prismaMock.editRequest.findUnique.mockResolvedValue(null);
});

describe("GET /api/editing/requests", () => {
  it("returns the access verdict, the creator's requests and their campaigns", async () => {
    const res = await GET(jsonReq({}, "GET") as never, {} as never);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.access.allowed).toBe(true);
    expect(body.requests).toEqual([]);
    expect(body.campaigns).toHaveLength(1);
  });

  it("reports no access when the creator has no assigned editor", async () => {
    H.state.hasAssignedEditor = false;
    const res = await GET(jsonReq({}, "GET") as never, {} as never);
    expect((await res.json()).access.allowed).toBe(false);
  });

  it("VIEW-AS: serves the ACTING creator, never the impersonator", async () => {
    H.state.sessionUserId = "leader-9";
    H.state.actingUserId = "creator-1";
    await GET(jsonReq({}, "GET") as never, {} as never);
    // The list read is scoped by the id the /editing guard admitted on.
    expect(H.prismaMock.editRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { creatorUserId: "creator-1" } }),
    );
  });
});

describe("POST /api/editing/requests", () => {
  it("ACCEPTS THE SHAPE THE CLIENT SENDS", async () => {
    const res = await POST(jsonReq(VALID_BODY) as never, {} as never);
    expect(res.status).toBe(200);
    expect(H.created).toHaveLength(1);
    expect(H.created[0].assets.create).toEqual([
      {
        kind: "VIDEO",
        storagePath: "videos/creator-1/clip.mp4",
        filename: "clip.mp4",
        contentType: "video/mp4",
        sizeBytes: 2048,
      },
    ]);
  });

  it("falls back to the pasted URL when the reference scrape fails", async () => {
    await POST(jsonReq(VALID_BODY) as never, {} as never);
    expect(H.created[0].referenceVideoId).toBe(VALID_BODY.referenceUrl);
    expect(H.created[0].referenceVideoType).toBeNull();
  });

  it("tells the assigned editor", async () => {
    await POST(jsonReq(VALID_BODY) as never, {} as never);
    expect(H.notifications).toHaveLength(1);
    expect((H.notifications[0] as any).userId).toBe("editor-1");
  });

  it("403s a creator with no assigned editor, and writes nothing", async () => {
    H.state.hasAssignedEditor = false;
    const res = await POST(jsonReq(VALID_BODY) as never, {} as never);
    expect(res.status).toBe(403);
    expect(H.created).toHaveLength(0);
  });

  it("404s a campaign that is not the creator's own", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, campaignId: "camp-theirs" }) as never,
      {} as never,
    );
    expect(res.status).toBe(404);
    expect(H.created).toHaveLength(0);
  });

  it("REFUSES a videoId that is not the creator's own", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, videoIds: ["vid-1", "vid-theirs"] }) as never,
      {} as never,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("INVALID_ASSET_PATH");
    expect(H.created).toHaveLength(0);
  });

  it("DROPS a scheduledPostId belonging to someone else instead of failing", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, scheduledPostId: "post-theirs" }) as never,
      {} as never,
    );
    expect(res.status).toBe(200);
    expect(H.created[0].scheduledPostId).toBeNull();
  });

  it("keeps a scheduledPostId the creator owns", async () => {
    await POST(
      jsonReq({ ...VALID_BODY, scheduledPostId: "post-mine" }) as never,
      {} as never,
    );
    expect(H.created[0].scheduledPostId).toBe("post-mine");
  });

  it("400s with no clips, naming the clips and not the reference video", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, videoIds: [] }) as never,
      {} as never,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("AUTO_EDIT_WITHOUT_MATERIAL");
  });

  it("400s a missing reference video", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, referenceUrl: "" }) as never,
      {} as never,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("NO_REFERENCE_VIDEO");
  });
});
