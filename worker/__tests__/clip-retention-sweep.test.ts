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
const mockRequestFindMany = vi.hoisted(() => vi.fn());
const mockAssetUpdateMany = vi.hoisted(() => vi.fn());
const mockDelete = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findMany: (...a: unknown[]) => mockVideoFindMany(...a),
      updateMany: (...a: unknown[]) => mockVideoUpdateMany(...a),
    },
    editRequest: {
      findMany: (...a: unknown[]) => mockRequestFindMany(...a),
    },
    editRequestAsset: {
      updateMany: (...a: unknown[]) => mockAssetUpdateMany(...a),
    },
  },
}));

vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => mockDelete(...a),
}));

import {
  runClipRetentionSweep,
  runEditAssetRetentionSweep,
  postBlocksClipDeletion,
  editRequestBlocksAssetDeletion,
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
    sizeBytes: 5000,
    scheduledPosts: posts,
    deliveredForPosts: delivered,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockVideoUpdateMany.mockResolvedValue({ count: 1 });
  mockAssetUpdateMany.mockResolvedValue({ count: 1 });
  mockVideoFindMany.mockResolvedValue([]);
  mockRequestFindMany.mockResolvedValue([]);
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

/* ══════════════════════════════════════════════════════════════════════════
 * PART TWO — the RAW CLIPS (`EditRequestAsset`).
 *
 * These are the creator's own uploaded footage and there is no second copy, so
 * every case below is a data-loss case. The two that matter most:
 *   · a revision is still possible → the clips are the ONLY source for it;
 *   · no traceable link to any post → we must not guess.
 * ══════════════════════════════════════════════════════════════════════════ */

const CUT = "edits/req_1/final.mp4";

function editRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: "req_1",
    status: "DELIVERED",
    deliveredAssetPath: CUT,
    scheduledPost: null,
    assets: [
      { id: "a1", storagePath: "clips/u1/raw-1.mp4", sizeBytes: 1000 },
      { id: "a2", storagePath: "clips/u1/raw-2.mp4", sizeBytes: 2000 },
    ],
    ...overrides,
  };
}

/** The delivered cut's Video row, carrying the posts it ended up on. */
function deliveredVideo(posts: unknown[], delivered: unknown[] = []) {
  return { storagePath: CUT, scheduledPosts: posts, deliveredForPosts: delivered };
}

function assetRow(overrides: Record<string, unknown> = {}) {
  return {
    status: "DELIVERED",
    deliveredAssetPath: CUT,
    posts: [post()],
    ...overrides,
  } as Parameters<typeof editRequestBlocksAssetDeletion>[0];
}

describe("editRequestBlocksAssetDeletion — when the raw clips may go", () => {
  it("delivered cut fully published past grace → deletable", () => {
    expect(editRequestBlocksAssetDeletion(assetRow(), NOW)).toBeNull();
  });

  it("boosted rail SHEET_PUBLISHED past grace → deletable", () => {
    expect(
      editRequestBlocksAssetDeletion(
        assetRow({ posts: [post({ publishHandoff: "SHEET_PUBLISHED" })] }),
        NOW,
      ),
    ).toBeNull();
  });

  it("⛔ boosted rail SHEET_WRITTEN → KEPT (a human has not posted it yet)", () => {
    expect(
      editRequestBlocksAssetDeletion(
        assetRow({ posts: [post({ publishHandoff: "SHEET_WRITTEN" })] }),
        NOW,
      ),
    ).toBe("handoff=SHEET_WRITTEN");
  });

  it("⛔ AVAILABLE → KEPT (still in the pool, nothing has been edited)", () => {
    expect(editRequestBlocksAssetDeletion(assetRow({ status: "AVAILABLE" }), NOW)).toBe(
      "request=AVAILABLE",
    );
  });

  it("⛔ CLAIMED → KEPT (an editor is working from these bytes right now)", () => {
    expect(editRequestBlocksAssetDeletion(assetRow({ status: "CLAIMED" }), NOW)).toBe(
      "request=CLAIMED",
    );
  });

  it("⛔ a revision round in flight → KEPT — `requestEditRevision` flips the request back to CLAIMED and NULLs the cut, and a remake needs the ORIGINAL clips", () => {
    expect(
      editRequestBlocksAssetDeletion(
        assetRow({ status: "CLAIMED", deliveredAssetPath: null, posts: [] }),
        NOW,
      ),
    ).toBe("request=CLAIMED");
  });

  it("⛔ CANCELLED → KEPT (refunded; nothing was ever posted from it)", () => {
    expect(editRequestBlocksAssetDeletion(assetRow({ status: "CANCELLED" }), NOW)).toBe(
      "request=CANCELLED",
    );
  });

  it("⛔ no traceable link to any post → KEPT, never guessed", () => {
    expect(editRequestBlocksAssetDeletion(assetRow({ posts: [] }), NOW)).toBe(
      "no-linked-post",
    );
  });

  it("⛔ delivered but no stored cut → KEPT (nothing to trace through)", () => {
    expect(
      editRequestBlocksAssetDeletion(assetRow({ deliveredAssetPath: null }), NOW),
    ).toBe("no-delivered-cut");
  });

  it("⛔ inside the grace window → KEPT", () => {
    const justPosted = new Date(NOW.getTime() - 1 * DAY);
    expect(
      editRequestBlocksAssetDeletion(
        assetRow({
          posts: [post({ targets: [{ status: "PUBLISHED", publishedAt: justPosted }] })],
        }),
        NOW,
      ),
    ).toBe("within-grace");
  });

  it("⛔ one unpublished target among many → KEPT", () => {
    expect(
      editRequestBlocksAssetDeletion(
        assetRow({
          posts: [
            post({
              targets: [
                { status: "PUBLISHED", publishedAt: LONG_AGO },
                { status: "FAILED", publishedAt: null },
              ],
            }),
          ],
        }),
        NOW,
      ),
    ).toBe("target=FAILED");
  });

  it("⛔ one blocking post among several keeps the whole bundle", () => {
    expect(
      editRequestBlocksAssetDeletion(
        assetRow({ posts: [post(), post({ publishHandoff: "SHEET_WRITTEN" })] }),
        NOW,
      ),
    ).toBe("handoff=SHEET_WRITTEN");
  });
});

describe("runEditAssetRetentionSweep", () => {
  it("deletes every un-swept asset and stamps each row", async () => {
    mockRequestFindMany.mockResolvedValue([editRequest()]);
    mockVideoFindMany.mockResolvedValue([deliveredVideo([post()])]);

    const r = await runEditAssetRetentionSweep(NOW);

    expect(mockDelete).toHaveBeenCalledWith("clips/u1/raw-1.mp4");
    expect(mockDelete).toHaveBeenCalledWith("clips/u1/raw-2.mp4");
    expect(mockAssetUpdateMany).toHaveBeenCalledWith({
      where: { id: "a1", clipsDeletedAt: null },
      data: { clipsDeletedAt: NOW },
    });
    expect(r).toMatchObject({
      requestsScanned: 1,
      scanned: 2,
      deleted: 2,
      kept: 0,
      failed: 0,
      bytes: 3000,
    });
  });

  it("the composer planner row is judged too, on top of the delivered cut's posts", async () => {
    mockRequestFindMany.mockResolvedValue([
      editRequest({ scheduledPost: post({ status: "SCHEDULED" }) }),
    ]);
    mockVideoFindMany.mockResolvedValue([deliveredVideo([post()])]);

    const r = await runEditAssetRetentionSweep(NOW);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(r.keptReasons).toMatchObject({ "status=SCHEDULED": 2 });
  });

  it("⛔ the delivered cut never became a Video → nothing is deleted", async () => {
    mockRequestFindMany.mockResolvedValue([editRequest()]);
    mockVideoFindMany.mockResolvedValue([]);

    const r = await runEditAssetRetentionSweep(NOW);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(r).toMatchObject({ deleted: 0, kept: 2 });
    expect(r.keptReasons).toMatchObject({ "no-linked-post": 2 });
  });

  it("only considers assets never swept before (idempotency across runs)", async () => {
    await runEditAssetRetentionSweep(NOW);
    const where = mockRequestFindMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      status: "DELIVERED",
      assets: { some: { clipsDeletedAt: null } },
    });
    expect(mockRequestFindMany.mock.calls[0][0].select.assets.where).toEqual({
      clipsDeletedAt: null,
    });
  });

  it("a re-run over an already-deleted object succeeds", async () => {
    mockRequestFindMany.mockResolvedValue([editRequest()]);
    mockVideoFindMany.mockResolvedValue([deliveredVideo([post()])]);
    mockDelete.mockRejectedValue(
      Object.assign(new Error("not found"), { name: "NoSuchKey" }),
    );
    // A racing tick already stamped both rows.
    mockAssetUpdateMany.mockResolvedValue({ count: 0 });

    const r = await runEditAssetRetentionSweep(NOW);
    expect(r).toMatchObject({ failed: 0, deleted: 0, bytes: 0 });
  });

  it("a real S3 failure leaves the row UNSTAMPED so the next tick retries", async () => {
    mockRequestFindMany.mockResolvedValue([editRequest()]);
    mockVideoFindMany.mockResolvedValue([deliveredVideo([post()])]);
    mockDelete.mockRejectedValue(
      Object.assign(new Error("AccessDenied"), { name: "AccessDenied" }),
    );

    const r = await runEditAssetRetentionSweep(NOW);
    expect(mockAssetUpdateMany).not.toHaveBeenCalled();
    expect(r).toMatchObject({ failed: 2, deleted: 0 });
  });

  it("⛔ dry run deletes nothing and stamps nothing, but still reports the bytes", async () => {
    mockRequestFindMany.mockResolvedValue([editRequest()]);
    mockVideoFindMany.mockResolvedValue([deliveredVideo([post()])]);

    const r = await runEditAssetRetentionSweep(NOW, { dryRun: true });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockAssetUpdateMany).not.toHaveBeenCalled();
    expect(r).toMatchObject({ deleted: 2, bytes: 3000 });
  });

  it("⛔ the finished-cut sweep honours dryRun too", async () => {
    mockVideoFindMany.mockResolvedValue([video([post()])]);
    const r = await runClipRetentionSweep(NOW, { dryRun: true });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockVideoUpdateMany).not.toHaveBeenCalled();
    expect(r).toMatchObject({ deleted: 1 });
  });
});
