/**
 * lib/ultra/__tests__/ready-import-recovery.test.ts — codex-711 finding #1.
 *
 * Adversarial coverage of `recoverFromReadyImportThrow`, the worker's handler
 * for a THROWN Ultra READY import (importUltraReadyFile only throws on a
 * genuine runtime error — every fail-closed hold is recorded + returned).
 *
 * The delivery-stranding bug: on a Postgres DEADLOCK aborting the attach tx
 * (ScheduledPost→EditTask vs. pool-submit's EditTask→ScheduledPost), the
 * pre-created Video + its (userId, driveFileId) dedupe marker survive, so every
 * future poll skips the file and the video attaches to nothing with no alert.
 * The recovery must, ONLY for that transient conflict, record a hold-alert and
 * DELETE the Video (freeing the marker) so the next poll re-imports cleanly —
 * and must NEVER delete the Video on any other error.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  videoDelete: vi.fn(async (..._a: unknown[]) => ({ id: "vid-1" })),
  deleteStorageObject: vi.fn(async (..._a: unknown[]) => {}),
  recordAlert: vi.fn(async (..._a: unknown[]) => {}),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { video: { delete: (...a: unknown[]) => h.videoDelete(...a) } },
}));
vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => h.deleteStorageObject(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));

import { recoverFromReadyImportThrow } from "@/lib/ultra/ready-import-recovery";

const BASE = {
  videoId: "vid-1",
  storagePath: "videos/creator-1/ready/abc.mp4",
  fileName: "RUGC-AB12CD final cut v3.mp4",
  folderId: "folder-1",
  campaignId: "camp-1",
  creatorUserId: "creator-1",
} as const;

const deadlock = () =>
  Object.assign(
    new Error("Transaction failed due to a write conflict or a deadlock."),
    { code: "P2034" },
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.deleteStorageObject.mockResolvedValue(undefined);
  h.videoDelete.mockResolvedValue({ id: "vid-1" });
});

describe("recoverFromReadyImportThrow — transient deadlock: hold + free marker", () => {
  it("P2034 → records a WARN hold-alert, deletes storage THEN the Video, returns recovered", async () => {
    const out = await recoverFromReadyImportThrow({ ...BASE, error: deadlock() });

    expect(out).toEqual({ kind: "recovered" });

    // Hold recorded — WARN, entity-scoped to the doomed video, drive-watch source.
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        source: "worker/drive-watch",
        code: "DRIVE_READY_UNMATCHED_IMPORT",
        entityType: "video",
        entityId: "vid-1",
        context: expect.objectContaining({ reason: "attach-deadlock-retryable" }),
      }),
    );

    // Marker freed: the exact Video row deleted → the next poll's dedupe query
    // (where driveFileId in [...] AND userId) will MISS it and re-import.
    expect(h.videoDelete).toHaveBeenCalledTimes(1);
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });

    // Storage object freed BEFORE the row (once the row is gone, storagePath is
    // the only reference — deleting after would orphan it).
    expect(h.deleteStorageObject).toHaveBeenCalledTimes(1);
    expect(h.deleteStorageObject).toHaveBeenCalledWith(BASE.storagePath);
    expect(h.deleteStorageObject.mock.invocationCallOrder[0]).toBeLessThan(
      h.videoDelete.mock.invocationCallOrder[0],
    );
  });

  it("raw Postgres 40P01 is also recovered (deadlock_detected SQLSTATE)", async () => {
    const out = await recoverFromReadyImportThrow({
      ...BASE,
      error: Object.assign(new Error("deadlock detected"), { code: "40P01" }),
    });
    expect(out).toEqual({ kind: "recovered" });
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
  });

  it("a failed storage delete is swallowed — the Video is STILL freed (delivery beats a stray object)", async () => {
    h.deleteStorageObject.mockRejectedValueOnce(new Error("supabase 500"));

    const out = await recoverFromReadyImportThrow({ ...BASE, error: deadlock() });

    expect(out).toEqual({ kind: "recovered" });
    // The marker MUST still be freed even though the object delete failed.
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
  });
});

describe("recoverFromReadyImportThrow — non-transient: rethrow, NEVER delete the Video", () => {
  it("a plain runtime error → rethrow, no alert, no deletes (marker kept = file stays held)", async () => {
    const out = await recoverFromReadyImportThrow({
      ...BASE,
      error: new Error("Supabase upload boom"),
    });

    expect(out).toEqual({ kind: "rethrow" });
    expect(h.recordAlert).not.toHaveBeenCalled();
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
    expect(h.videoDelete).not.toHaveBeenCalled();
  });

  it("a P2002 dedupe unique violation → rethrow, Video NOT deleted (never destroy a real import)", async () => {
    const out = await recoverFromReadyImportThrow({
      ...BASE,
      error: Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
        meta: { target: ["userId", "driveFileId"] },
      }),
    });

    expect(out).toEqual({ kind: "rethrow" });
    expect(h.videoDelete).not.toHaveBeenCalled();
  });
});
