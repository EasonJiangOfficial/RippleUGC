/**
 * FINISH files the delivered cut as a `PostEditDelivery` ROW, not only as
 * `ScheduledPost.editedVideoId`.
 *
 * ── WHY THE ROW EXISTS ────────────────────────────────────────────────────
 * `editedVideoId` is ONE column. Round 2's FINISH overwrites it, so round 1's
 * cut stops being reachable the moment round 2 lands, and files 2..n of a
 * round (attached through /api/editor/posts/[id]/deliveries) would sit in a
 * list that did not contain the cut they belong with. The row is stamped with
 * `revisionNumber`, which is what pairs "revision 2 asked for X" with "here is
 * what came back for revision 2".
 *
 * ⛔ THE HOLD IS UNCHANGED. `lib/posts/editor-hold.ts` never reads this table.
 * FINISH still writes the cut to `editedVideoId` and never to `videoId`, and
 * the creator's single "Use this video" press is still the only acceptance.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

const prismaMock = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
  video: { findUnique: vi.fn() },
  editBreak: { findFirst: vi.fn() },
  postEditDelivery: { findFirst: vi.fn(), aggregate: vi.fn(), create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const lockEditPostRowMock = vi.hoisted(() => vi.fn());
const closeBreaksMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/locked-post", async original => ({
  ...(await original<typeof import("@/lib/editor/locked-post")>()),
  lockEditPostRow: (...a: unknown[]) => lockEditPostRowMock(...a),
  closeAndSummarizeSessionBreaks: (...a: unknown[]) => closeBreaksMock(...a),
}));

vi.mock("@/lib/notification-service", () => ({
  notifyCreatorEditDelivered: async () => undefined,
}));

const headObjectMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  headObject: (...a: unknown[]) => headObjectMock(...a),
}));

import { PATCH } from "@/app/api/editor/videos/[id]/route";

const IN_PROGRESS_ROW = {
  publishTransport: null,
  id: "post-1",
  userId: "creator-1",
  creativePhase: "EDITING",
  editorState: "IN_PROGRESS",
  editStartedAt: new Date("2026-08-20T09:00:00Z"),
  // START stamps the delivery clock; that clock, not the column, says the
  // job is out (lib/posts/editor-hold.ts, 2026-10-13).
  editDeliveryDueAt: new Date("2099-01-01T00:00:00Z"),
  editDoneAt: null,
  editedByUserId: "editor-1",
  editNetMs: 0,
  editBreakCount: 0,
  editRevisionCount: 2,
  description: "Morning routine",
  script: null,
};

const CUT = {
  userId: "editor-1",
  filename: "round-3-cut.mp4",
  mimeType: "video/mp4",
  sizeBytes: BigInt(88_000_000),
  storagePath: "editor-1/vid-cut.mp4",
};

function call(body: unknown) {
  return PATCH(
    new NextRequest("http://localhost/api/editor/videos/post-1", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ id: "post-1" }) },
  );
}

/** The data the ONE delivery-row create wrote. */
function filed(): Record<string, unknown> {
  expect(prismaMock.postEditDelivery.create).toHaveBeenCalledTimes(1);
  return prismaMock.postEditDelivery.create.mock.calls[0][0].data as Record<
    string,
    unknown
  >;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireEditorMock.mockResolvedValue({
    userId: "editor-1",
    creatorUserIds: ["creator-1"],
    error: null,
  });
  prismaMock.scheduledPost.findUnique.mockResolvedValue(IN_PROGRESS_ROW);
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.video.findUnique.mockResolvedValue(CUT);
  prismaMock.editBreak.findFirst.mockResolvedValue(null);
  prismaMock.postEditDelivery.findFirst.mockResolvedValue(null);
  prismaMock.postEditDelivery.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  prismaMock.postEditDelivery.create.mockResolvedValue({ id: "del-1" });
  lockEditPostRowMock.mockResolvedValue(IN_PROGRESS_ROW);
  closeBreaksMock.mockResolvedValue({ closedMs: 0, closedCount: 0 });
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock),
  );
  headObjectMock.mockResolvedValue({ contentLength: 88_000_000, contentType: "video/mp4" });
});

describe("FINISH { deliveredVideoId } — the round keeps its file", () => {
  it("files the cut on the round the LOCKED post is on", async () => {
    const res = await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(res.status).toBe(200);
    expect(filed()).toMatchObject({
      scheduledPostId: "post-1",
      revisionNumber: 2,
      deliveredByUserId: "editor-1",
      videoId: "vid-cut",
      kind: "VIDEO",
      storagePath: "editor-1/vid-cut.mp4",
      filename: "round-3-cut.mp4",
      contentType: "video/mp4",
      sizeBytes: 88_000_000,
      sortOrder: 0,
    });
  });

  it("appends after files already attached to the same round", async () => {
    prismaMock.postEditDelivery.aggregate.mockResolvedValue({ _max: { sortOrder: 3 } });
    await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(filed().sortOrder).toBe(4);
  });

  it("does NOT double the tray when the same file was already attached", async () => {
    prismaMock.postEditDelivery.findFirst.mockResolvedValue({ id: "already" });
    const res = await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(res.status).toBe(200);
    expect(prismaMock.postEditDelivery.create).not.toHaveBeenCalled();
    // The state flip still happened; only the duplicate row was skipped.
    expect(prismaMock.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
  });

  it("writes NO row when Finish carries no file", async () => {
    await call({ action: "FINISH" });
    expect(prismaMock.postEditDelivery.create).not.toHaveBeenCalled();
    expect(headObjectMock).not.toHaveBeenCalled();
    const patch = prismaMock.scheduledPost.updateMany.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(patch).not.toHaveProperty("editedVideoId");
  });

  it("a file-less Finish PROMOTES the first confirmed VIDEO already on this round", async () => {
    prismaMock.postEditDelivery.findFirst
      .mockResolvedValueOnce({ videoId: "vid-cut" })
      .mockResolvedValueOnce({ id: "already" });
    const res = await call({ action: "FINISH" });
    expect(res.status).toBe(200);
    expect(prismaMock.video.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "vid-cut" } }),
    );
    const patch = prismaMock.scheduledPost.updateMany.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(patch.editedVideoId).toBe("vid-cut");
    expect(prismaMock.postEditDelivery.create).not.toHaveBeenCalled();
  });

  it("the promote lookup never takes a phantom, another job, another round, or a still", async () => {
    await call({ action: "FINISH" });
    expect(prismaMock.postEditDelivery.findFirst.mock.calls[0][0]).toMatchObject({
      where: {
        scheduledPostId: "post-1",
        revisionNumber: 2,
        deliveredByUserId: "editor-1",
        uploadedAt: { not: null },
        videoId: { not: null },
        kind: "VIDEO",
      },
      orderBy: { sortOrder: "asc" },
    });
  });

  it("an explicit deliveredVideoId still wins over whatever is already on the tray", async () => {
    prismaMock.postEditDelivery.findFirst.mockResolvedValue({ videoId: "vid-tray" });
    await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(prismaMock.video.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "vid-cut" } }),
    );
    const patch = prismaMock.scheduledPost.updateMany.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(patch.editedVideoId).toBe("vid-cut");
    expect(prismaMock.postEditDelivery.findFirst).toHaveBeenCalledTimes(1);
  });

  it("writes NO row when the video is not this editor's", async () => {
    prismaMock.video.findUnique.mockResolvedValue({ ...CUT, userId: "editor-9" });
    const res = await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(res.status).toBe(403);
    expect(prismaMock.postEditDelivery.create).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("leaves uploadedAt NULL when storage does not hold the object", async () => {
    headObjectMock.mockResolvedValue(null);
    await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(filed().uploadedAt).toBeNull();
  });

  it("stamps uploadedAt when it does", async () => {
    await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(filed().uploadedAt).toBeInstanceOf(Date);
  });

  it("still writes the cut to editedVideoId and NEVER to videoId", async () => {
    await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    const patch = prismaMock.scheduledPost.updateMany.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(patch.editedVideoId).toBe("vid-cut");
    expect(patch).not.toHaveProperty("videoId");
  });
});
