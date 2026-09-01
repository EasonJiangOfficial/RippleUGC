/**
 * worker/clip-retention-sweep.ts — deleting posted footage from S3.
 *
 * This sweep DESTROYS DATA, so the cases below are the deliverable, not a
 * formality. The one that matters most is `SHEET_WRITTEN`: that state means the
 * boosted row reached the staff sheet and the partner has NOT posted yet, so
 * deleting there would destroy the file they are about to post with.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockVideoFindMany = vi.hoisted(() => vi.fn());
const mockVideoUpdateMany = vi.hoisted(() => vi.fn());
const mockDelete = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findMany: (...a: unknown[]) => mockVideoFindMany(...a),
      updateMany: (...a: unknown[]) => mockVideoUpdateMany(...a),
    },
  },
}));

vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => mockDelete(...a),
}));

import {
  runClipRetentionSweep,
  postBlocksClipDeletion,
  CLIP_RETENTION_GRACE_DAYS,
} from "@/worker/clip-retention-sweep";

const NOW = new Date("2026-08-31T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
/** Comfortably outside the grace window. */
const LONG_AGO = new Date(NOW.getTime() - (CLIP_RETENTION_GRACE_DAYS + 1) * DAY);

function post(overrides: Record<string, unknown> = {}) {
  return {
    status: "PUBLISHED",
    publishHandoff: null,
    creativePhase: "POSTED",
    targets: [{ status: "PUBLISHED", publishedAt: LONG_AGO }],
    plannedEditRequests: [],
    ...overrides,
  } as Parameters<typeof postBlocksClipDeletion>[0];
}

function video(posts: unknown[], delivered: unknown[] = []) {
  return {
    id: "vid_1",
    storagePath: "videos/u1/clip.mp4",
    scheduledPosts: posts,
    deliveredForPosts: delivered,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockVideoUpdateMany.mockResolvedValue({ count: 1 });
  mockDelete.mockResolvedValue(undefined);
});

describe("postBlocksClipDeletion — what counts as posted", () => {
  it("normal rail, fully published and past grace → deletable", () => {
    expect(postBlocksClipDeletion(post(), NOW)).toBeNull();
  });

  it("boosted rail SHEET_PUBLISHED and past grace → deletable", () => {
    expect(
      postBlocksClipDeletion(post({ publishHandoff: "SHEET_PUBLISHED" }), NOW),
    ).toBeNull();
  });

  it("⛔ boosted rail SHEET_WRITTEN → KEPT (the partner has not posted yet)", () => {
    expect(
      postBlocksClipDeletion(post({ publishHandoff: "SHEET_WRITTEN" }), NOW),
    ).toBe("handoff=SHEET_WRITTEN");
  });

  it("⛔ boosted rail SHEET_PENDING → KEPT", () => {
    expect(
      postBlocksClipDeletion(post({ publishHandoff: "SHEET_PENDING" }), NOW),
    ).toBe("handoff=SHEET_PENDING");
  });

  it("multi-target with one platform still pending → KEPT", () => {
    const p = post({
      targets: [
        { status: "PUBLISHED", publishedAt: LONG_AGO },
        { status: "SCHEDULED", publishedAt: null },
      ],
    });
    expect(postBlocksClipDeletion(p, NOW)).toBe("target=SCHEDULED");
  });

  it("multi-target with one FAILED (retry reads the same object) → KEPT", () => {
    const p = post({
      targets: [
        { status: "PUBLISHED", publishedAt: LONG_AGO },
        { status: "FAILED", publishedAt: null },
      ],
    });
    expect(postBlocksClipDeletion(p, NOW)).toBe("target=FAILED");
  });

  it("inside the grace period → KEPT", () => {
    const p = post({
      targets: [
        { status: "PUBLISHED", publishedAt: new Date(NOW.getTime() - DAY) },
      ],
    });
    expect(postBlocksClipDeletion(p, NOW)).toBe("within-grace");
  });

  it("a post with no targets is never deletable", () => {
    expect(postBlocksClipDeletion(post({ targets: [] }), NOW)).toBe("no-targets");
  });

  it("a live edit request → KEPT", () => {
    expect(
      postBlocksClipDeletion(
        post({ plannedEditRequests: [{ status: "CLAIMED" }] }),
        NOW,
      ),
    ).toBe("edit-in-flight");
  });

  it("a revision round back at the editor (creativePhase EDITING) → KEPT", () => {
    expect(postBlocksClipDeletion(post({ creativePhase: "EDITING" }), NOW)).toBe(
      "out-at-editor",
    );
  });

  it("a DELIVERED edit request no longer blocks", () => {
    expect(
      postBlocksClipDeletion(
        post({ plannedEditRequests: [{ status: "DELIVERED" }] }),
        NOW,
      ),
    ).toBeNull();
  });

  it("an unpublished post → KEPT", () => {
    expect(postBlocksClipDeletion(post({ status: "SCHEDULED" }), NOW)).toBe(
      "status=SCHEDULED",
    );
  });
});

describe("runClipRetentionSweep", () => {
  it("deletes the object and stamps the row", async () => {
    mockVideoFindMany.mockResolvedValue([video([post()])]);
    const r = await runClipRetentionSweep(NOW);
    expect(mockDelete).toHaveBeenCalledWith("videos/u1/clip.mp4");
    expect(mockVideoUpdateMany).toHaveBeenCalledWith({
      where: { id: "vid_1", clipsDeletedAt: null },
      data: { clipsDeletedAt: NOW },
    });
    expect(r).toMatchObject({ scanned: 1, deleted: 1, kept: 0, failed: 0 });
  });

  it("only considers videos never swept before (idempotency across runs)", async () => {
    mockVideoFindMany.mockResolvedValue([]);
    await runClipRetentionSweep(NOW);
    expect(mockVideoFindMany.mock.calls[0][0].where).toMatchObject({
      clipsDeletedAt: null,
    });
  });

  it("a second run over an already-deleted object succeeds and deletes nothing twice", async () => {
    mockVideoFindMany.mockResolvedValue([video([post()])]);
    // The row was stamped by a racing tick: updateMany matches 0.
    mockVideoUpdateMany.mockResolvedValue({ count: 0 });
    const missing = Object.assign(new Error("not found"), { name: "NoSuchKey" });
    mockDelete.mockRejectedValue(missing);

    const r = await runClipRetentionSweep(NOW);
    expect(r).toMatchObject({ scanned: 1, deleted: 0, failed: 0 });
  });

  it("ONE blocking post keeps the file for every post sharing it", async () => {
    mockVideoFindMany.mockResolvedValue([
      video([post(), post({ publishHandoff: "SHEET_WRITTEN" })]),
    ]);
    const r = await runClipRetentionSweep(NOW);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(r).toMatchObject({ kept: 1, deleted: 0 });
  });

  it("a video still sitting as an UNACCEPTED editor delivery is kept", async () => {
    mockVideoFindMany.mockResolvedValue([
      video([post()], [post({ status: "SCHEDULED", creativePhase: "FEEDBACK" })]),
    ]);
    const r = await runClipRetentionSweep(NOW);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(r).toMatchObject({ kept: 1 });
  });

  it("a real S3 failure leaves the row UNSTAMPED so the next tick retries", async () => {
    mockVideoFindMany.mockResolvedValue([video([post()])]);
    mockDelete.mockRejectedValue(
      Object.assign(new Error("AccessDenied"), { name: "AccessDenied" }),
    );
    const r = await runClipRetentionSweep(NOW);
    expect(mockVideoUpdateMany).not.toHaveBeenCalled();
    expect(r).toMatchObject({ failed: 1, deleted: 0 });
  });
});
