/**
 * The editor→creator round trip closes IN THE PRODUCT.
 *
 * Owner, 2026-08-18: *"when the editor gets done and attaches it on their end
 * it should show up on the creator's end"*.
 *
 * Before this, `PATCH /api/editor/videos/[id] { action: "FINISH" }` flipped the
 * row to FEEDBACK and attached NOTHING — the finished file only ever reached a
 * creator out of band (a Drive import), so there was no in-product delivery to
 * surface at all. FINISH now optionally carries `deliveredVideoId`.
 *
 * Three properties are pinned, and each one is a real defect if it breaks:
 *
 *   1. The delivery is written to `editedVideoId`, NEVER to `videoId`.
 *      `videoId` is what the publish path posts. Repointing it here would
 *      change what goes live with no human in the loop and would drop the
 *      creator's own footage link.
 *   2. It rides the SAME compare-and-set as the state flip, so a finished row
 *      and a delivered cut can never disagree.
 *   3. The Video must belong to the CALLING EDITOR. Without that, an editor
 *      could point a creator's post at any video id they could guess, and the
 *      creator would be shown a stranger's file as "your editor's delivery".
 *
 * A should-pass test that fails on the real route is a REAL bug (reported).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

const prismaMock = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
  video: { findUnique: vi.fn() },
  editBreak: { findFirst: vi.fn() },
  postEditDelivery: {
    findFirst: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
  },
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

/**
 * FINISH now also files the cut as a `PostEditDelivery` row (one row per
 * delivered FILE), so the round keeps its whole set and an earlier round's cut
 * survives the next `editedVideoId` overwrite. That needs a storage HEAD and
 * the delivery table; both are stubbed here so these tests keep asserting the
 * transition, which is what they are about.
 */
vi.mock("@/lib/storage", () => ({
  headObject: async () => ({ contentLength: 1_024, contentType: "video/mp4" }),
}));

import { PATCH } from "@/app/api/editor/videos/[id]/route";

/** A row mid-edit: the only state FINISH is allowed to act on. */
const IN_PROGRESS_ROW = {
  publishTransport: null,
  id: "post-1",
  userId: "creator-1",
  creativePhase: "EDITING",
  editorState: "IN_PROGRESS",
  editStartedAt: new Date("2026-08-18T09:00:00Z"),
  // START's delivery clock: it, not the column, says the job is out (2026-10-13).
  editDeliveryDueAt: new Date("2099-01-01T00:00:00Z"),
  editDoneAt: null,
  editedByUserId: "editor-1",
  editNetMs: 0,
  editBreakCount: 0,
  editRevisionCount: 0,
};

function call(body: unknown, id = "post-1") {
  return PATCH(
    new NextRequest("http://localhost/api/editor/videos/post-1", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireEditorMock.mockResolvedValue({
    userId: "editor-1",
    creatorUserIds: ["creator-1"],
    error: null,
  });
  prismaMock.scheduledPost.findUnique.mockResolvedValue(IN_PROGRESS_ROW);
  prismaMock.editBreak.findFirst.mockResolvedValue(null);
  lockEditPostRowMock.mockResolvedValue(IN_PROGRESS_ROW);
  closeBreaksMock.mockResolvedValue({ closedMs: 0, closedCount: 0 });
  prismaMock.postEditDelivery.findFirst.mockResolvedValue(null);
  prismaMock.postEditDelivery.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  prismaMock.postEditDelivery.create.mockResolvedValue({ id: "del-1" });
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock),
  );
});

/** The `data` object the one compare-and-set wrote. */
function writtenPatch(): Record<string, unknown> {
  expect(prismaMock.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
  return prismaMock.scheduledPost.updateMany.mock.calls[0][0]
    .data as Record<string, unknown>;
}

describe("PATCH /api/editor/videos/[id] — FINISH carrying the delivered cut", () => {
  it("writes the cut to editedVideoId and NEVER touches videoId", async () => {
    prismaMock.video.findUnique.mockResolvedValue({ userId: "editor-1" });

    const res = await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(res.status).toBe(200);

    const patch = writtenPatch();
    expect(patch.editedVideoId).toBe("vid-cut");
    expect(patch.editorDeliveredAt).toBeInstanceOf(Date);
    // The publish path is untouched. This is the whole point of the column.
    expect(patch).not.toHaveProperty("videoId");
    // …and the row still transitions exactly as a plain FINISH does.
    expect(patch.editorState).toBe("DONE");
    expect(patch.creativePhase).toBe("FEEDBACK");
  });

  it("rides the SAME compare-and-set as the state flip — one write, not two", async () => {
    prismaMock.video.findUnique.mockResolvedValue({ userId: "editor-1" });
    await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(prismaMock.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    const where = prismaMock.scheduledPost.updateMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      id: "post-1",
      editorState: "IN_PROGRESS",
      creativePhase: "EDITING",
    });
  });

  it("FINISH with no file is still the transition it always was", async () => {
    const res = await call({ action: "FINISH" });
    expect(res.status).toBe(200);
    expect(prismaMock.video.findUnique).not.toHaveBeenCalled();
    const patch = writtenPatch();
    expect(patch).not.toHaveProperty("editedVideoId");
    expect(patch).not.toHaveProperty("editorDeliveredAt");
    expect(patch.editorState).toBe("DONE");
  });

  it("refuses a Video the caller does not own — 403 and NO write", async () => {
    prismaMock.video.findUnique.mockResolvedValue({ userId: "some-other-user" });

    const res = await call({ action: "FINISH", deliveredVideoId: "vid-theirs" });
    expect(res.status).toBe(403);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a Video that does not exist — 404 and NO write", async () => {
    prismaMock.video.findUnique.mockResolvedValue(null);

    const res = await call({ action: "FINISH", deliveredVideoId: "vid-gone" });
    expect(res.status).toBe(404);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("the IDOR guard still runs first — another org's post is 403, unread", async () => {
    requireEditorMock.mockResolvedValue({
      userId: "editor-1",
      creatorUserIds: ["someone-else"],
      error: null,
    });

    const res = await call({ action: "FINISH", deliveredVideoId: "vid-cut" });
    expect(res.status).toBe(403);
    expect(prismaMock.video.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});
