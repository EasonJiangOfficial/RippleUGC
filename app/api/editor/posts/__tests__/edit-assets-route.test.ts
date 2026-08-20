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
  mockSignedUrl.mockImplementation(async (path: string) => `https://s3.test/${path}?sig=x`);
});

describe("editor asset listing", () => {
  it("lists EVERY asset of EVERY kind, not just the video", async () => {
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { assets: { id: string; kind: string }[] };
    expect(body.assets.map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    expect(new Set(body.assets.map((a) => a.kind))).toEqual(
      new Set(["VIDEO", "AUDIO", "IMAGE"]),
    );
  });

  it("gives every asset a working download link and never leaks the storage key", async () => {
    const res = await GET(undefined as never, params as never);
    const body = (await res.json()) as {
      assets: { downloadUrl: string | null; storagePath?: string }[];
    };
    for (const asset of body.assets) {
      expect(asset.downloadUrl).toMatch(/^https:\/\/s3\.test\//);
      expect(asset.storagePath).toBeUndefined();
    }
  });

  it("only asks for CONFIRMED assets, in display order", async () => {
    await GET(undefined as never, params as never);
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
    const res = await GET(undefined as never, params as never);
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
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
    expect(mockSignedUrl).not.toHaveBeenCalled();
  });

  it("403s an editor with a seat but an EMPTY assignment set", async () => {
    mockRequireEditor.mockResolvedValue({ ...editorOk, creatorUserIds: [] });
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
  });

  it("passes the guard's own refusal straight through", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireEditor.mockResolvedValue({
      creatorUserIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(403);
    expect(mockPrisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("404s a post that does not exist", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(null);
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(404);
    expect(mockPrisma.postEditAsset.findMany).not.toHaveBeenCalled();
  });
});
