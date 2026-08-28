/**
 * GET /api/editor/posts/[id]/edit-assets — the fence, and what gets listed.
 *
 * The critical assertion is the IDOR one: an editor whose assignment set does
 * NOT contain the post's creator gets 403 and NO asset read happens at all. The
 * PR #777 lesson is that "holds an editor seat" is not "is THIS creator's
 * editor"; a route that fenced on the seat alone would pass every other test
 * here and still leak another org's footage.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn() },
  postEditAsset: { findMany: vi.fn() },
  editRequest: { count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockSignedUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...args: unknown[]) => mockSignedUrl(...args),
}));

import { GET } from "@/app/api/editor/posts/[id]/edit-assets/route";

const params = { params: Promise.resolve({ id: "post-1" }) };

const editorOk = {
  userId: "editor-1",
  brandId: "org-1",
  creatorUserIds: ["creator-a"],
  error: null,
};

const ROWS = [
  {
    id: "a1",
    kind: "VIDEO",
    filename: "b-roll-kitchen.mov",
    contentType: "video/quicktime",
    sizeBytes: 12_345,
    storagePath: "creator-a/edit-assets/a1.mov",
  },
  {
    id: "a2",
    kind: "AUDIO",
    filename: "whoosh.wav",
    contentType: "audio/wav",
    sizeBytes: 4_096,
    storagePath: "creator-a/edit-assets/a2.wav",
  },
  {
    id: "a3",
    kind: "IMAGE",
    filename: "product.png",
    contentType: "image/png",
    sizeBytes: 2_048,
    storagePath: "creator-a/edit-assets/a3.png",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue(editorOk);
  mockPrisma.scheduledPost.findUnique.mockResolvedValue({
    id: "post-1",
    userId: "creator-a",
  });
  mockPrisma.postEditAsset.findMany.mockResolvedValue(ROWS);
  // No marketplace claim by default: the assigned path must not depend on one.
  mockPrisma.editRequest.count.mockResolvedValue(0);
  mockSignedUrl.mockImplementation(async (path: string) => `https://s3.test/${path}?sig=x`);
});

/**
 * The handler reads `req.url` for its `?download=<assetId>` branch, so these
 * tests hand it a real Request. It used to take `_req: unknown` and ignore it,
 * which is why `undefined as never` was ever enough. No assertion changed —
 * only what the handler is called WITH.
 */
const url = (qs = "") =>
  new Request(`https://app.test/api/editor/posts/p_1/edit-assets${qs}`);

describe("editor asset listing", () => {
  it("lists EVERY asset of EVERY kind, not just the video", async () => {
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { assets: { id: string; kind: string }[] };
    expect(body.assets.map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    expect(new Set(body.assets.map((a) => a.kind))).toEqual(
      new Set(["VIDEO", "AUDIO", "IMAGE"]),
    );
  });

  it("gives every asset a working download link and never leaks the storage key", async () => {
    const res = await GET(url() as never, params as never);
    const body = (await res.json()) as {
      assets: { downloadUrl: string | null; storagePath?: string }[];
    };
    for (const asset of body.assets) {
      expect(asset.downloadUrl).toMatch(/^https:\/\/s3\.test\//);
      expect(asset.storagePath).toBeUndefined();
    }
  });

  it("only asks for CONFIRMED assets, in display order", async () => {
    await GET(url() as never, params as never);
    expect(mockPrisma.postEditAsset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { scheduledPostId: "post-1", uploadedAt: { not: null } },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      }),
    );
  });

  it("survives one unsignable key without blanking the whole list", async () => {
    mockSignedUrl.mockImplementation(async (path: string) => {
      if (path.endsWith("a2.wav")) throw new Error("nope");
      return `https://s3.test/${path}`;
    });
    const res = await GET(url() as never, params as never);
    const body = (await res.json()) as { assets: { id: string; downloadUrl: string | null }[] };
    expect(body.assets).toHaveLength(3);
    expect(body.assets.find((a) => a.id === "a2")!.downloadUrl).toBeNull();
    expect(body.assets.find((a) => a.id === "a1")!.downloadUrl).not.toBeNull();
  });
});

describe("the fence", () => {
  it("403s a post whose creator is NOT in this editor's assignment set, and reads nothing", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue({
      id: "post-1",
      // A real creator, in some org, just not one assigned to THIS editor.
      userId: "creator-elsewhere",
    });
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
    expect(mockSignedUrl).not.toHaveBeenCalled();
  });

  it("403s an editor with a seat but an EMPTY assignment set", async () => {
    mockRequireEditor.mockResolvedValue({ ...editorOk, creatorUserIds: [] });
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
  });

  it("passes the guard's own refusal straight through", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireEditor.mockResolvedValue({
      creatorUserIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("404s a post that does not exist", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(null);
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(404);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
  });
});


/**
 * ═══ THE SECOND WAY IN: A LIVE MARKETPLACE CLAIM ═══════════════════════════
 * Owner, 2026-08-27: *"im on the editor side theres none of the materials the
 * creator uplaoded, eidtor should see all the materials and be able to download
 * them"*.
 *
 * A pool job goes to whichever in-scope editor claims it first, and that editor
 * is routinely NOT assigned to the creator. Fencing on `creatorUserIds` alone
 * 403'd every marketplace claimant off the footage they had just taken the job
 * to edit — so the job was visible and the material was not.
 *
 * The rule this pins: ASSIGNED **or** HOLDS A LIVE CLAIM ON THIS POST. Neither
 * is still a refusal, and a lapsed claim is not a live one.
 */
describe("the marketplace claimant", () => {
  const unassigned = { ...editorOk, userId: "editor-pool", creatorUserIds: [] };

  it("is served the footage when they hold a live claim on THIS post", async () => {
    mockRequireEditor.mockResolvedValue(unassigned);
    mockPrisma.editRequest.count.mockResolvedValue(1);

    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { assets: { downloadUrl: string | null }[] };
    expect(body.assets).toHaveLength(3);
    expect(body.assets.every((a) => a.downloadUrl !== null)).toBe(true);
  });

  it("looks for a LIVE claim held by THIS editor on THIS post — nothing wider", async () => {
    mockRequireEditor.mockResolvedValue(unassigned);
    mockPrisma.editRequest.count.mockResolvedValue(1);
    await GET(url() as never, params as never);

    expect(mockPrisma.editRequest.count).toHaveBeenCalledWith({
      where: {
        scheduledPostId: "post-1",
        editorUserId: "editor-pool",
        // CANCELLED is absent on purpose: the Q14 delivery-timeout sweep leaves
        // `editorUserId` ON the cancelled row, so status is the ONLY term that
        // ends a lapsed editor's access.
        status: { in: ["CLAIMED", "DELIVERED"] },
      },
    });
  });

  it("403s an editor with NEITHER an assignment NOR a claim, and reads nothing", async () => {
    mockRequireEditor.mockResolvedValue(unassigned);
    mockPrisma.editRequest.count.mockResolvedValue(0);

    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
    expect(mockSignedUrl).not.toHaveBeenCalled();
  });

  it("403s without querying at all when the session carries no user id", async () => {
    mockRequireEditor.mockResolvedValue({ ...unassigned, userId: undefined });

    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(403);
    // ⚠️ `editorUserId: undefined` DROPS the Prisma filter, which would admit
    // anyone holding any claim on this post. It must never reach the query.
    expect(mockPrisma.editRequest.count).not.toHaveBeenCalled();
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
  });

  it("an ASSIGNED editor is served without a claim lookup at all", async () => {
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(200);
    expect(mockPrisma.editRequest.count).not.toHaveBeenCalled();
  });
});

/**
 * `?download=<assetId>` — THE HREF THAT CANNOT GO STALE.
 *
 * This tray lists on open and its presigned URLs live `DOWNLOAD_URL_TTL_SEC`
 * (600). An editor is expected to sit here far longer than ten minutes —
 * reading the brief and watching the reference video IS the job — so hanging
 * the Download button on the listing's URL hands them a row of dead buttons.
 * The button points at this route instead and the signature is minted on the
 * press. Same shape as app/api/editor/requests/[id]/assets/route.ts.
 *
 * The security property being pinned: `assetId` is matched against the rows
 * this caller was ALREADY scoped to, so the branch adds no second
 * authorization path. Every refusal above still applies to it.
 */
describe("?download=<assetId> re-signs on the press", () => {
  it("302s to a signature minted NOW, not to the one in the listing", async () => {
    const res = await GET(url("?download=a2") as never, params as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "https://s3.test/creator-a/edit-assets/a2.wav?sig=x",
    );
    // Signed for THIS press, with the filename so the header says attachment.
    expect(mockSignedUrl).toHaveBeenCalledWith(
      "creator-a/edit-assets/a2.wav",
      600,
      "whoosh.wav",
    );
  });

  it("is never cached, because the thing it redirects to expires", async () => {
    // A cached 302 would replay a dead capability minutes later.
    const res = await GET(url("?download=a1") as never, params as never);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("404s an asset id that is not in THIS caller's scoped rows", async () => {
    // The id exists somewhere, just not in the list this editor was served.
    const res = await GET(url("?download=someone-elses") as never, params as never);
    expect(res.status).toBe(404);
    expect(mockSignedUrl).not.toHaveBeenCalled();
  });

  it("404s rather than redirecting when the key cannot be signed", async () => {
    mockSignedUrl.mockRejectedValue(new Error("bad key"));
    const res = await GET(url("?download=a1") as never, params as never);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "That file isn't available to download right now.",
    });
  });

  it("applies the SAME fence — an unassigned editor with no claim is refused", async () => {
    mockRequireEditor.mockResolvedValue({ ...editorOk, creatorUserIds: ["other"] });
    mockPrisma.editRequest.count.mockResolvedValue(0);
    const res = await GET(url("?download=a1") as never, params as never);
    expect(res.status).toBe(403);
    expect(mockSignedUrl).not.toHaveBeenCalled();
  });

  it("serves a marketplace claimant, the same as the listing does", async () => {
    mockRequireEditor.mockResolvedValue({ ...editorOk, creatorUserIds: ["other"] });
    mockPrisma.editRequest.count.mockResolvedValue(1);
    const res = await GET(url("?download=a3") as never, params as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("a3.png");
  });

  it("without the param it still returns the JSON listing", async () => {
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(200);
    expect((await res.json()).assets).toHaveLength(3);
  });
});
