/**
 * GET /api/posts/[id]/deliveries — the creator's view of everything the editor
 * sent back, across every round.
 *
 * ⚠️ THE ONE THAT MATTERS: a row with `uploadedAt: null` is an ABANDONED
 * upload. `/api/videos/presign` writes its `Video` row before the bytes are
 * PUT, so a delivery really can point at an object that is not there. Listing
 * one shows the creator a phantom file whose download 404s. The filter lives
 * in `confirmedDeliveriesQuery`, and this asserts the route uses it rather
 * than restating the predicate.
 *
 * The route is also READ-ONLY on purpose: downloading a delivered file is not
 * accepting it. `lib/posts/editor-hold.ts` still reads exactly the two columns
 * it always did, and the single press that repoints `videoId` is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => requireSessionMock() }));

const prismaMock = vi.hoisted(() => ({
  scheduledPost: { findFirst: vi.fn() },
  postEditDelivery: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const signedUrlMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => signedUrlMock(...a),
}));

import { GET } from "@/app/api/posts/[id]/deliveries/route";
import { confirmedDeliveriesQuery } from "@/lib/editing/edit-deliveries";

const params = { params: Promise.resolve({ id: "post-1" }) };

const ROWS = [
  {
    id: "d2",
    revisionNumber: 1,
    videoId: "vid-cut-2",
    kind: "VIDEO",
    filename: "cut-v2.mp4",
    contentType: "video/mp4",
    sizeBytes: 30_000,
    storagePath: "editor-1/vid-cut-2.mp4",
    uploadedAt: new Date("2026-08-20T10:00:00Z"),
    createdAt: new Date("2026-08-20T09:59:00Z"),
  },
  {
    id: "d1",
    revisionNumber: 0,
    videoId: null,
    kind: "IMAGE",
    filename: "thumbnail.png",
    contentType: "image/png",
    sizeBytes: 2_048,
    storagePath: "editor-1/thumb.png",
    uploadedAt: new Date("2026-08-19T10:00:00Z"),
    createdAt: new Date("2026-08-19T09:59:00Z"),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "creator-1", error: null });
  prismaMock.scheduledPost.findFirst.mockResolvedValue({ id: "post-1" });
  prismaMock.postEditDelivery.findMany.mockResolvedValue(ROWS);
  signedUrlMock.mockImplementation(async (path: string) => `https://s3.test/${path}`);
});

describe("the phantom-file filter", () => {
  it("asks ONLY for confirmed rows, through the shared query", async () => {
    await GET(undefined as never, params as never);
    const arg = prismaMock.postEditDelivery.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ scheduledPostId: "post-1", uploadedAt: { not: null } });
    // Not a restatement: the exact object the shared helper produces.
    expect(arg.where).toEqual(confirmedDeliveriesQuery("post-1").where);
    expect(arg.orderBy).toEqual(confirmedDeliveriesQuery("post-1").orderBy);
  });

  it("an abandoned row is invisible to the creator, so no phantom download", async () => {
    // The route's `where` is what excludes it; prove the route cannot list one
    // by handing the filter a row set the query would never return.
    prismaMock.postEditDelivery.findMany.mockImplementation(
      async ({ where }: { where: { uploadedAt?: { not: null } } }) =>
        where.uploadedAt?.not === null ? [ROWS[0]] : ROWS,
    );
    const res = await GET(undefined as never, params as never);
    const body = (await res.json()) as { deliveries: { id: string }[] };
    expect(body.deliveries.map((d) => d.id)).toEqual(["d2"]);
  });
});

describe("what the creator gets", () => {
  it("lists every file of every round, with a working link and no storage key", async () => {
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      deliveries: {
        id: string;
        revisionNumber: number;
        downloadUrl: string | null;
        storagePath?: string;
      }[];
    };
    expect(body.deliveries.map((d) => d.id)).toEqual(["d2", "d1"]);
    expect(body.deliveries.map((d) => d.revisionNumber)).toEqual([1, 0]);
    for (const d of body.deliveries) {
      expect(d.downloadUrl).toMatch(/^https:\/\/s3\.test\//);
      expect(d.storagePath).toBeUndefined();
    }
  });

  it("keeps the videoId, so a delivered cut is distinguishable from a thumbnail", async () => {
    const res = await GET(undefined as never, params as never);
    const body = (await res.json()) as { deliveries: { videoId: string | null }[] };
    expect(body.deliveries.map((d) => d.videoId)).toEqual(["vid-cut-2", null]);
  });

  it("survives one unsignable key without blanking the whole list", async () => {
    signedUrlMock.mockImplementation(async (path: string) => {
      if (path.endsWith("thumb.png")) throw new Error("nope");
      return `https://s3.test/${path}`;
    });
    const res = await GET(undefined as never, params as never);
    const body = (await res.json()) as { deliveries: { id: string; downloadUrl: string | null }[] };
    expect(body.deliveries).toHaveLength(2);
    expect(body.deliveries.find((d) => d.id === "d1")!.downloadUrl).toBeNull();
    expect(body.deliveries.find((d) => d.id === "d2")!.downloadUrl).not.toBeNull();
  });
});

describe("the fence", () => {
  it("404s a post the caller does not own, and reads no delivery row", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(404);
    expect(prismaMock.postEditDelivery.findMany).not.toHaveBeenCalled();
  });

  it("scopes the post lookup to the session user, never the post id alone", async () => {
    await GET(undefined as never, params as never);
    expect(prismaMock.scheduledPost.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "post-1", userId: "creator-1" } }),
    );
  });
});
