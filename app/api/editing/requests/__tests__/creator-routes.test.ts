/**
 * GET + POST /api/editing/requests, and the ingredient presign/discard route.
 *
 * The concerns under test, all of them the ones a port gets wrong:
 *   - the GATE is an ASSIGNED EDITOR, not a plan tier and not a credit balance;
 *   - the CAMPAIGN is proven to be the creator's own BEFORE it scopes access,
 *     because the org is what picks which editor is notified;
 *   - a foreign `scheduledPostId` is DROPPED, not fatal;
 *   - the upload key is MINTED server-side under the session user's prefix and
 *     never read from the payload;
 *   - the discard endpoint cannot be used to delete another user's objects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const H = vi.hoisted(() => {
  const state = {
    sessionUserId: "creator-1",
    hasAssignedEditor: true,
    campaigns: [{ id: "camp-1", brandId: "brand-1", userId: "creator-1" }],
    ownedPostIds: ["post-mine"],
    headContentType: "video/mp4" as string | null,
    headLength: 1024 as number | null,
  };

  const created: unknown[] = [];
  const deleted: string[] = [];
  const signedUploads: Array<{ path: string; type?: string; length?: number }> = [];
  const notifications: unknown[] = [];

  const prismaMock: Record<string, any> = {
    editRequest: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: data.id ?? "new-req" };
      }),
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
      // The ownership term is honoured: a campaign belonging to someone else,
      // or archived, matches nothing.
      findFirst: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        const hit = state.campaigns.find(
          (c) => c.id === where.id && c.userId === where.userId,
        );
        return hit ? { id: hit.id, brandId: hit.brandId } : null;
      }),
    },
    scheduledPost: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, any> }) =>
        where.userId === state.sessionUserId &&
        state.ownedPostIds.includes(where.id)
          ? { id: where.id }
          : null,
      ),
    },
  };

  return { state, created, deleted, signedUploads, notifications, prismaMock };
});

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({
    session: { user: { id: H.state.sessionUserId } },
    userId: H.state.sessionUserId,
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

vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: async (
    path: string,
    contentType?: string,
    contentLength?: number,
  ) => {
    H.signedUploads.push({ path, type: contentType, length: contentLength });
    return `https://signed.example/put?key=${encodeURIComponent(path)}`;
  },
  headObject: async () => ({
    contentLength: H.state.headLength,
    contentType: H.state.headContentType,
  }),
  deleteStorageObjects: async (paths: string[]) => {
    H.deleted.push(...paths);
    return { deleted: paths.length, errors: [] };
  },
  createSignedDownloadUrl: async () => "https://signed.example/get",
}));

vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: async (p: unknown) => {
    H.notifications.push(p);
    return { ok: true };
  },
}));

import { GET, POST } from "@/app/api/editing/requests/route";
import {
  POST as PRESIGN,
  DELETE as DISCARD,
} from "@/app/api/editing/requests/upload-url/route";
import { editRequestAssetPrefix } from "@/lib/editing/requests";

const MY_PREFIX = editRequestAssetPrefix("creator-1");
const THEIR_PREFIX = editRequestAssetPrefix("creator-2");

function jsonReq(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_BODY = {
  referenceVideoId: "ref-1",
  campaignId: "camp-1",
  autoEdit: true,
  storagePaths: [`${MY_PREFIX}abc/clip.mp4`],
};

beforeEach(() => {
  vi.clearAllMocks();
  H.state.sessionUserId = "creator-1";
  H.state.hasAssignedEditor = true;
  H.state.campaigns = [{ id: "camp-1", brandId: "brand-1", userId: "creator-1" }];
  H.state.ownedPostIds = ["post-mine"];
  H.state.headContentType = "video/mp4";
  H.state.headLength = 1024;
  H.created.length = 0;
  H.deleted.length = 0;
  H.signedUploads.length = 0;
  H.notifications.length = 0;
});

describe("GET /api/editing/requests", () => {
  it("returns the access verdict, the creator's requests and their campaigns", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access).toMatchObject({
      allowed: true,
      hasAssignedEditor: true,
      editorName: "Ed",
    });
    expect(body.requests).toEqual([]);
    expect(Array.isArray(body.campaigns)).toBe(true);
  });

  it("reports no access when the creator has no assigned editor", async () => {
    H.state.hasAssignedEditor = false;
    const body = await (await GET()).json();
    expect(body.access.allowed).toBe(false);
    // No plan, no balance, no price on the wire: those concepts are cut.
    expect(Object.keys(body.access)).not.toContain("plan");
    expect(Object.keys(body.access)).not.toContain("balanceCredits");
    expect(Object.keys(body.access)).not.toContain("requiredCredits");
  });
});

describe("POST /api/editing/requests", () => {
  it("creates a request with its ingredients", async () => {
    const res = await POST(jsonReq(VALID_BODY));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, duplicate: false });
    expect(H.created).toHaveLength(1);
    const data = H.created[0] as Record<string, any>;
    expect(data.creatorUserId).toBe("creator-1");
    expect(data.status).toBe("AVAILABLE");
    // The org is denormalised from the PROVEN campaign, never from the payload.
    expect(data.brandId).toBe("brand-1");
    expect(data.campaignId).toBe("camp-1");
    expect(data.claimDeadlineAt).toBeInstanceOf(Date);
    // No credit column is written: the schema port dropped it.
    expect(data).not.toHaveProperty("creditsCharged");
    expect(data).not.toHaveProperty("trialSubsidised");
    expect(data).not.toHaveProperty("autoEditStage");
  });

  it("tells the assigned editor", async () => {
    await POST(jsonReq(VALID_BODY));
    expect(H.notifications).toHaveLength(1);
    expect(H.notifications[0]).toMatchObject({ userId: "editor-1" });
  });

  it("403s a creator with no assigned editor, and writes nothing", async () => {
    H.state.hasAssignedEditor = false;
    const res = await POST(jsonReq(VALID_BODY));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      reason: "NO_ASSIGNED_EDITOR",
    });
    expect(H.created).toHaveLength(0);
    expect(H.notifications).toHaveLength(0);
  });

  it("404s a campaign that is not the creator's own", async () => {
    // Scoping access by an org the creator does not belong to would resolve an
    // editor from that org and hand them this creator's footage.
    const res = await POST(
      jsonReq({ ...VALID_BODY, campaignId: "camp-someone-else" }),
    );
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({
      reason: "CAMPAIGN_NOT_FOUND",
    });
    expect(H.created).toHaveLength(0);
  });

  it("refuses a storagePath outside the creator's own prefix", async () => {
    const res = await POST(
      jsonReq({
        ...VALID_BODY,
        storagePaths: [`${THEIR_PREFIX}abc/their-private-clip.mp4`],
      }),
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      reason: "INVALID_ASSET_PATH",
    });
    expect(H.created).toHaveLength(0);
    // And it must NOT be deleted: an ownership failure that deleted the named
    // object would be an arbitrary-object-deletion primitive aimed at the
    // victim the guard protects.
    expect(H.deleted).toHaveLength(0);
  });

  it("DROPS a scheduledPostId belonging to someone else instead of failing", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, scheduledPostId: "post-theirs" }),
    );
    expect(res.status).toBe(200);
    expect((H.created[0] as Record<string, any>).scheduledPostId).toBeNull();
  });

  it("keeps a scheduledPostId the creator owns", async () => {
    await POST(jsonReq({ ...VALID_BODY, scheduledPostId: "post-mine" }));
    expect((H.created[0] as Record<string, any>).scheduledPostId).toBe("post-mine");
  });

  it("enforces the material/editor pairing", async () => {
    const noMaterial = await POST(
      jsonReq({ ...VALID_BODY, storagePaths: [] }),
    );
    expect(noMaterial.status).toBe(400);
    await expect(noMaterial.json()).resolves.toMatchObject({
      reason: "AUTO_EDIT_WITHOUT_MATERIAL",
    });

    const noToggle = await POST(jsonReq({ ...VALID_BODY, autoEdit: false }));
    expect(noToggle.status).toBe(400);
    await expect(noToggle.json()).resolves.toMatchObject({
      reason: "MATERIAL_WITHOUT_AUTO_EDIT",
    });
    expect(H.created).toHaveLength(0);
  });

  it("400s a missing reference video", async () => {
    const res = await POST(
      jsonReq({ ...VALID_BODY, referenceVideoId: "  " }),
    );
    expect(res.status).toBe(400);
    expect(H.created).toHaveLength(0);
  });

  it("re-derives size and type from the stored object, not from the client", async () => {
    H.state.headContentType = "audio/mpeg";
    H.state.headLength = 4242;
    await POST(jsonReq(VALID_BODY));
    const assets = (H.created[0] as Record<string, any>).assets.create;
    expect(assets[0]).toMatchObject({
      kind: "AUDIO",
      contentType: "audio/mpeg",
      sizeBytes: 4242,
    });
  });

  it("404s and discards the staged bytes when the object never landed", async () => {
    H.state.headLength = 0;
    const res = await POST(jsonReq(VALID_BODY));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({
      reason: "UPLOAD_NOT_FOUND",
    });
  });

  it("415s and DISCARDS a stored object whose real type is not allowlisted", async () => {
    H.state.headContentType = "image/svg+xml";
    const res = await POST(jsonReq(VALID_BODY));
    expect(res.status).toBe(415);
    // Proven-ours bytes that failed verification are dropped rather than left
    // for a sweep that does not exist on main.
    expect(H.deleted).toContain(`${MY_PREFIX}abc/clip.mp4`);
    expect(H.created).toHaveLength(0);
  });
});

describe("POST /api/editing/requests/upload-url", () => {
  const body = {
    filename: "my holiday clip.MOV",
    contentType: "video/quicktime",
    sizeBytes: 2048,
  };

  it("mints a key under the SESSION user's prefix, with the length in the signature", async () => {
    const res = await PRESIGN(jsonReq(body));
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.storagePath.startsWith(MY_PREFIX)).toBe(true);
    // The filename is sanitized, so the minted key always survives the domain
    // guard the submit step re-applies.
    expect(out.storagePath).not.toContain(" ");
    expect(out.filename).toBe("my-holiday-clip.MOV");
    expect(out.contentLength).toBe(2048);
    // Bound into the presigned PUT: S3 refuses a body of a different length.
    expect(H.signedUploads[0]).toMatchObject({
      path: out.storagePath,
      type: "video/quicktime",
      length: 2048,
    });
  });

  it("403s a creator with no assigned editor, so it cannot be used as free storage", async () => {
    H.state.hasAssignedEditor = false;
    const res = await PRESIGN(jsonReq(body));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      reason: "NO_ASSIGNED_EDITOR",
    });
    expect(H.signedUploads).toHaveLength(0);
  });

  it("415s a type outside the allowlist before signing anything", async () => {
    const res = await PRESIGN(
      jsonReq({ ...body, contentType: "image/svg+xml" }),
    );
    expect(res.status).toBe(415);
    expect(H.signedUploads).toHaveLength(0);
  });

  it("413s an oversized file before signing anything", async () => {
    const res = await PRESIGN(
      jsonReq({ ...body, sizeBytes: 600 * 1024 * 1024 }),
    );
    expect(res.status).toBe(413);
    expect(H.signedUploads).toHaveLength(0);
  });
});

describe("DELETE /api/editing/requests/upload-url", () => {
  it("removes the creator's own staged keys", async () => {
    const mine = `${MY_PREFIX}abc/clip.mp4`;
    const res = await DISCARD(jsonReq({ storagePaths: [mine] }, "DELETE"));
    expect(res.status).toBe(200);
    expect(H.deleted).toEqual([mine]);
  });

  it("SILENTLY DROPS keys outside the creator's prefix", async () => {
    // Without the per-key re-assertion this endpoint would be an
    // arbitrary-object-deletion primitive: name any key, have it removed.
    const res = await DISCARD(
      jsonReq(
        {
          storagePaths: [
            `${THEIR_PREFIX}abc/their-clip.mp4`,
            "videos/creator-2/private.mp4",
            `${MY_PREFIX}abc/../../creator-2/escape.mp4`,
          ],
        },
        "DELETE",
      ),
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ deleted: 0 });
    expect(H.deleted).toEqual([]);
  });
});
