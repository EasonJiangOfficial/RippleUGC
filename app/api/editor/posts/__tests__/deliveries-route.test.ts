/**
 * /api/editor/posts/[id]/deliveries — the editor's outbound files for a round.
 *
 * The properties that are real defects if they break:
 *
 *   1. IDOR. An editor whose assignment set does NOT contain the post's
 *      creator gets 403 and NOTHING is written. "Holds an editor seat" is not
 *      "is THIS creator's editor" (the PR #777 lesson).
 *   2. The Video must be one THIS editor owns, or an editor could attach a
 *      stranger's file to a creator's post as "your editor's delivery".
 *   3. `uploadedAt` is stamped from a REAL headObject. `/api/videos/presign`
 *      creates its row before the bytes are PUT, so a video id can name an
 *      object that never arrived. A NULL row is kept and shown to the editor,
 *      and the creator's listing filters it out.
 *   4. The round comes from the LOCK-HELD post, so a concurrent
 *      REQUEST_REVISION cannot file this delivery under the previous round.
 *   5. Re-attaching the same file is idempotent: a double press must not
 *      double the tray.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

const prismaMock = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn() },
  video: { findMany: vi.fn() },
  postEditDelivery: {
    findMany: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const headObjectMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  headObject: (...a: unknown[]) => headObjectMock(...a),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

import { GET, POST, DELETE } from "@/app/api/editor/posts/[id]/deliveries/route";

const params = { params: Promise.resolve({ id: "post-1" }) };

const VIDEO = {
  id: "vid-cut",
  filename: "final-cut.mp4",
  mimeType: "video/mp4",
  sizeBytes: BigInt(41_000_000),
  storagePath: "editor-1/vid-cut.mp4",
};

function attach(videoIds: string[]) {
  return POST(
    new NextRequest("http://localhost/api/editor/posts/post-1/deliveries", {
      method: "POST",
      body: JSON.stringify({ videoIds }),
      headers: { "Content-Type": "application/json" },
    }),
    params as never,
  );
}

/** The rows the ONE createMany wrote. */
function created(): Record<string, unknown>[] {
  expect(prismaMock.postEditDelivery.createMany).toHaveBeenCalledTimes(1);
  return prismaMock.postEditDelivery.createMany.mock.calls[0][0]
    .data as Record<string, unknown>[];
}

beforeEach(() => {
  vi.clearAllMocks();
  requireEditorMock.mockResolvedValue({
    userId: "editor-1",
    creatorUserIds: ["creator-1"],
    error: null,
  });
  prismaMock.scheduledPost.findUnique.mockImplementation(
    async ({ select }: { select: Record<string, boolean> }) =>
      "editRevisionCount" in select
        ? { editRevisionCount: 2 }
        : { id: "post-1", userId: "creator-1" },
  );
  prismaMock.video.findMany.mockResolvedValue([VIDEO]);
  prismaMock.postEditDelivery.findMany.mockResolvedValue([]);
  prismaMock.postEditDelivery.createMany.mockResolvedValue({ count: 1 });
  prismaMock.postEditDelivery.deleteMany.mockResolvedValue({ count: 1 });
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock),
  );
  headObjectMock.mockResolvedValue({ contentLength: 41_000_000, contentType: "video/mp4" });
});

describe("the fence", () => {
  it("403s an editor who is not assigned to this post's creator, writing nothing", async () => {
    requireEditorMock.mockResolvedValue({
      userId: "editor-9",
      creatorUserIds: ["someone-else"],
      error: null,
    });
    const res = await attach(["vid-cut"]);
    expect(res.status).toBe(403);
    expect(prismaMock.postEditDelivery.createMany).not.toHaveBeenCalled();
    expect(prismaMock.video.findMany).not.toHaveBeenCalled();
  });

  it("404s a post that does not exist", async () => {
    prismaMock.scheduledPost.findUnique.mockResolvedValue(null);
    expect((await attach(["vid-cut"])).status).toBe(404);
  });

  it("only ever asks for videos this editor OWNS", async () => {
    await attach(["vid-cut"]);
    expect(prismaMock.video.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["vid-cut"] }, userId: "editor-1" },
      }),
    );
  });

  it("refuses the whole batch when one id is missing or not theirs", async () => {
    prismaMock.video.findMany.mockResolvedValue([VIDEO]);
    const res = await attach(["vid-cut", "vid-someone-elses"]);
    expect(res.status).toBe(404);
    expect(prismaMock.postEditDelivery.createMany).not.toHaveBeenCalled();
  });
});

describe("writing the round", () => {
  it("stamps the round read UNDER THE LOCK, not the pre-lock read", async () => {
    await attach(["vid-cut"]);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(created()[0]).toMatchObject({ revisionNumber: 2 });
  });

  it("copies the storage columns off the Video and clamps the BigInt size", async () => {
    await attach(["vid-cut"]);
    expect(created()[0]).toMatchObject({
      scheduledPostId: "post-1",
      deliveredByUserId: "editor-1",
      videoId: "vid-cut",
      kind: "VIDEO",
      storagePath: "editor-1/vid-cut.mp4",
      filename: "final-cut.mp4",
      contentType: "video/mp4",
      sizeBytes: 41_000_000,
      sortOrder: 0,
    });
  });

  it("appends after the files already on this round, keeping display order", async () => {
    prismaMock.postEditDelivery.findMany.mockResolvedValue([
      { videoId: "vid-old", sortOrder: 0 },
      { videoId: "vid-older", sortOrder: 1 },
    ]);
    prismaMock.video.findMany.mockResolvedValue([
      VIDEO,
      { ...VIDEO, id: "vid-thumb", filename: "thumb.png", mimeType: "image/png" },
    ]);
    await attach(["vid-cut", "vid-thumb"]);
    expect(created().map((r) => r.sortOrder)).toEqual([2, 3]);
    expect(created().map((r) => r.kind)).toEqual(["VIDEO", "IMAGE"]);
  });

  it("is idempotent: re-attaching a file already on the round writes nothing", async () => {
    prismaMock.postEditDelivery.findMany.mockResolvedValue([
      { videoId: "vid-cut", sortOrder: 0 },
    ]);
    const res = await attach(["vid-cut"]);
    expect(res.status).toBe(200);
    expect(prismaMock.postEditDelivery.createMany).not.toHaveBeenCalled();
  });

  it("refuses a batch that would push this round past the cap", async () => {
    prismaMock.postEditDelivery.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => ({ videoId: `old-${i}`, sortOrder: i })),
    );
    const res = await attach(["vid-cut"]);
    expect(res.status).toBe(400);
    expect(prismaMock.postEditDelivery.createMany).not.toHaveBeenCalled();
  });
});

describe("uploadedAt — the abandoned upload", () => {
  it("stamps uploadedAt when storage really holds the object", async () => {
    await attach(["vid-cut"]);
    expect(created()[0].uploadedAt).toBeInstanceOf(Date);
  });

  it("leaves uploadedAt NULL when the object never arrived", async () => {
    headObjectMock.mockResolvedValue(null);
    await attach(["vid-cut"]);
    expect(created()[0].uploadedAt).toBeNull();
    // The row is still written: the editor must be able to SEE that it failed.
    expect(created()).toHaveLength(1);
  });

  it("writes the size storage reports, not the size the row claimed", async () => {
    headObjectMock.mockResolvedValue({ contentLength: 999, contentType: "video/mp4" });
    await attach(["vid-cut"]);
    expect(created()[0].sizeBytes).toBe(999);
  });

  it("asks storage BEFORE opening the transaction", async () => {
    const order: string[] = [];
    headObjectMock.mockImplementation(async () => {
      order.push("head");
      return { contentLength: 1, contentType: "video/mp4" };
    });
    prismaMock.$transaction.mockImplementation(
      async (cb: (tx: unknown) => Promise<unknown>) => {
        order.push("tx");
        return cb(prismaMock);
      },
    );
    await attach(["vid-cut"]);
    expect(order).toEqual(["head", "tx"]);
  });
});

describe("listing and removing", () => {
  it("lists EVERY row for the editor, unfinished ones included", async () => {
    prismaMock.postEditDelivery.findMany.mockResolvedValue([
      {
        id: "d1",
        revisionNumber: 1,
        videoId: "v1",
        kind: "VIDEO",
        filename: "cut.mp4",
        contentType: "video/mp4",
        sizeBytes: 10,
        sortOrder: 0,
        uploadedAt: null,
      },
    ]);
    const res = await GET(undefined as never, params as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deliveries: { uploadedAt: string | null }[] };
    // The creator's route filters these out; the person who uploaded it must not.
    expect(body.deliveries).toHaveLength(1);
    expect(body.deliveries[0].uploadedAt).toBeNull();
    expect(prismaMock.postEditDelivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { scheduledPostId: "post-1" } }),
    );
  });

  it("removes the ROW only, scoped to the post, and never the storage object", async () => {
    const res = await DELETE(
      new NextRequest(
        "http://localhost/api/editor/posts/post-1/deliveries?deliveryId=d1",
        { method: "DELETE" },
      ),
      params as never,
    );
    expect(res.status).toBe(200);
    expect(prismaMock.postEditDelivery.deleteMany).toHaveBeenCalledWith({
      where: { id: "d1", scheduledPostId: "post-1" },
    });
  });

  it("403s a remove from an unassigned editor before touching a row", async () => {
    requireEditorMock.mockResolvedValue({
      userId: "editor-9",
      creatorUserIds: [],
      error: null,
    });
    const res = await DELETE(
      new NextRequest(
        "http://localhost/api/editor/posts/post-1/deliveries?deliveryId=d1",
        { method: "DELETE" },
      ),
      params as never,
    );
    expect(res.status).toBe(403);
    expect(prismaMock.postEditDelivery.deleteMany).not.toHaveBeenCalled();
  });
});

describe("what this route must never do", () => {
  it("touches no publish column: no videoId, editedVideoId, phase or status write", async () => {
    await attach(["vid-cut"]);
    const written = JSON.stringify(created());
    expect(written).not.toContain("editedVideoId");
    expect(written).not.toContain("creativePhase");
    expect(written).not.toContain("editorState");
  });
});
