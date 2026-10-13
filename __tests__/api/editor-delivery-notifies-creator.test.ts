/**
 * The creator is TOLD their cut arrived.
 *
 * `app/api/editor/videos/[id]/route.ts` contained zero notify calls and
 * `lib/editor/workflow.ts` has none, so the only editor -> creator signal was
 * the post silently failing to publish (lib/posts/editor-hold.ts holds it).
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

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  notifyCreatorEditDelivered: (...a: unknown[]) => notifyMock(...a),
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

const IN_PROGRESS_ROW = {
  publishTransport: null,
  id: "post-1",
  userId: "creator-1",
  creativePhase: "EDITING",
  editorState: "IN_PROGRESS",
  editStartedAt: new Date("2026-08-18T09:00:00Z"),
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

beforeEach(() => {
  vi.clearAllMocks();
  requireEditorMock.mockResolvedValue({
    userId: "editor-1",
    creatorUserIds: ["creator-1"],
    error: null,
  });
  prismaMock.scheduledPost.findUnique.mockResolvedValue(IN_PROGRESS_ROW);
  prismaMock.editBreak.findFirst.mockResolvedValue(null);
  prismaMock.video.findUnique.mockResolvedValue({ userId: "editor-1" });
  lockEditPostRowMock.mockResolvedValue(IN_PROGRESS_ROW);
  closeBreaksMock.mockResolvedValue({ closedMs: 0, closedCount: 0 });
  prismaMock.postEditDelivery.findFirst.mockResolvedValue(null);
  prismaMock.postEditDelivery.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  prismaMock.postEditDelivery.create.mockResolvedValue({ id: "del-1" });
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock),
  );
  notifyMock.mockResolvedValue(undefined);
});

describe("PATCH /api/editor/videos/[id] FINISH", () => {
  it("notifies the creator when a cut is actually delivered", async () => {
    const res = await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    expect(res.status).toBe(200);
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith({
      creatorUserId: "creator-1",
      editorUserId: "editor-1",
      postId: "post-1",
      videoLabel: "Morning routine",
      revisionCount: 2,
    });
  });

  it("says nothing when FINISH carries no file (the Drive path)", async () => {
    await call({ action: "FINISH" });
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("says nothing when the row was already finished (idempotent re-FINISH)", async () => {
    prismaMock.scheduledPost.findUnique.mockResolvedValue({
      ...IN_PROGRESS_ROW,
      editorState: "DONE",
      creativePhase: "FEEDBACK",
      editDoneAt: new Date(),
    });
    await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("says nothing when a concurrent FINISH won the compare-and-set", async () => {
    lockEditPostRowMock.mockResolvedValue({
      ...IN_PROGRESS_ROW,
      editorState: "DONE",
    });
    await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("never notifies on a plain START", async () => {
    await call({ action: "START" });
    expect(notifyMock).not.toHaveBeenCalled();
  });
});
