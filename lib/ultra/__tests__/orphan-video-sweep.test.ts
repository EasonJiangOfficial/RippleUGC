/**
 * F2 — the orphaned-Video reconciliation sweep (lib/ultra/orphan-video-sweep.ts).
 *
 * Driven against a FAITHFUL in-memory emulation of the Prisma calls the sweep
 * uses: `video.findMany` applies the REAL predicate (createdAt < cutoff AND zero
 * ScheduledPost referrers AND zero UnifiedVideo referrers), and the in-tx
 * `scheduledPost.count` / `unifiedVideo.count` read LIVE referrer state. Because
 * the mocks are real filters — not rubber stamps — a wrong `where` clause (e.g.
 * forgetting the UnifiedVideo referrer, using the wrong cutoff, or DROPPING the
 * in-transaction re-check) makes these assertions FAIL rather than pass.
 *
 * The concurrent-re-attach case mutates referrer state INSIDE the `$transaction`
 * mock (a re-attach committing exactly as the delete tx opens), so the ONLY
 * thing that saves the media is the in-tx re-check — which is the self-mutation
 * the gate targets.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-07-09T12:00:00.000Z");

interface VideoRow {
  id: string;
  storagePath: string;
  thumbnailPath: string | null;
  createdAt: Date;
  /** Live ScheduledPost referrer count (onDelete: Cascade). */
  postRefs: number;
  /** Live UnifiedVideo referrer count (onDelete: SetNull). */
  unifiedRefs: number;
}

const state = vi.hoisted(() => ({
  videos: [] as VideoRow[],
  /** Optional hook: runs when a delete tx opens (simulate a racing re-attach). */
  onTxOpen: null as null | (() => void),
  deletedIds: [] as string[],
}));

const deleteStorageObjectMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => deleteStorageObjectMock(...a),
}));

function findVideo(id: string): VideoRow | undefined {
  return state.videos.find((v) => v.id === id);
}

/** The interactive-transaction client — reads/writes the SAME live state. */
const txClient = {
  $queryRaw: async (_strings: TemplateStringsArray, id: string) =>
    findVideo(id) ? [{ id }] : [],
  scheduledPost: {
    count: async ({ where }: { where: { videoId: string } }) =>
      findVideo(where.videoId)?.postRefs ?? 0,
  },
  unifiedVideo: {
    count: async ({ where }: { where: { videoId: string } }) =>
      findVideo(where.videoId)?.unifiedRefs ?? 0,
  },
  video: {
    delete: async ({ where }: { where: { id: string } }) => {
      state.videos = state.videos.filter((v) => v.id !== where.id);
      state.deletedIds.push(where.id);
      return { id: where.id };
    },
  },
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findMany: async ({
        where,
      }: {
        where: {
          createdAt: { lt: Date };
          scheduledPosts: { none: Record<string, never> };
          unifiedVideos: { none: Record<string, never> };
        };
      }) =>
        // Faithful NOT-EXISTS + cutoff filter (the DB's semantics, not the
        // code's clause): only rows OLDER than cutoff with ZERO referrers on
        // BOTH relations are candidates.
        state.videos
          .filter(
            (v) =>
              v.createdAt.getTime() < where.createdAt.lt.getTime() &&
              v.postRefs === 0 &&
              v.unifiedRefs === 0,
          )
          .map((v) => ({
            id: v.id,
            storagePath: v.storagePath,
            thumbnailPath: v.thumbnailPath,
          })),
    },
    $transaction: async <T>(cb: (tx: typeof txClient) => Promise<T>) => {
      // A racing re-attach commits exactly as our delete tx opens.
      if (state.onTxOpen) state.onTxOpen();
      return cb(txClient);
    },
  },
}));

import {
  sweepOrphanedVideos,
  ORPHAN_VIDEO_SAFETY_WINDOW_MS,
} from "@/lib/ultra/orphan-video-sweep";

beforeEach(() => {
  vi.clearAllMocks();
  state.videos = [];
  state.onTxOpen = null;
  state.deletedIds = [];
  deleteStorageObjectMock.mockResolvedValue(undefined);
});

describe("sweepOrphanedVideos", () => {
  it("reclaims an orphan older than the window: storage objects AND row deleted", async () => {
    state.videos = [
      {
        id: "v-old",
        storagePath: "videos/v-old.mp4",
        thumbnailPath: "thumbs/v-old.jpg",
        createdAt: new Date(NOW.getTime() - 48 * HOUR),
        postRefs: 0,
        unifiedRefs: 0,
      },
    ];

    const summary = await sweepOrphanedVideos(NOW);

    expect(state.deletedIds).toEqual(["v-old"]);
    expect(findVideo("v-old")).toBeUndefined();
    // Both the video object and its thumbnail are removed.
    expect(deleteStorageObjectMock.mock.calls.map((c) => c[0])).toEqual([
      "videos/v-old.mp4",
      "thumbs/v-old.jpg",
    ]);
    expect(summary).toEqual({
      scanned: 1,
      deleted: 1,
      skipped: 0,
      storageDeleted: 2,
      storageFailed: 0,
    });
  });

  it("leaves a young orphan (inside the safety window) untouched", async () => {
    state.videos = [
      {
        id: "v-young",
        storagePath: "videos/v-young.mp4",
        thumbnailPath: null,
        // Just inside the window — must NOT be reclaimed.
        createdAt: new Date(NOW.getTime() - (ORPHAN_VIDEO_SAFETY_WINDOW_MS - HOUR)),
        postRefs: 0,
        unifiedRefs: 0,
      },
    ];

    const summary = await sweepOrphanedVideos(NOW);

    expect(state.deletedIds).toEqual([]);
    expect(findVideo("v-young")).toBeDefined();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(summary.scanned).toBe(0);
    expect(summary.deleted).toBe(0);
  });

  it("leaves an OLD video still referenced by a ScheduledPost untouched (cascade would delete the post)", async () => {
    state.videos = [
      {
        id: "v-ref-post",
        storagePath: "videos/v-ref-post.mp4",
        thumbnailPath: null,
        createdAt: new Date(NOW.getTime() - 72 * HOUR),
        postRefs: 1, // a live post references it
        unifiedRefs: 0,
      },
    ];

    const summary = await sweepOrphanedVideos(NOW);

    expect(state.deletedIds).toEqual([]);
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(summary.scanned).toBe(0);
  });

  it("leaves an OLD video still referenced only by a UnifiedVideo untouched (set-null would break the library entry)", async () => {
    state.videos = [
      {
        id: "v-ref-unified",
        storagePath: "videos/v-ref-unified.mp4",
        thumbnailPath: null,
        createdAt: new Date(NOW.getTime() - 72 * HOUR),
        postRefs: 0,
        unifiedRefs: 1, // a library entry references it
      },
    ];

    const summary = await sweepOrphanedVideos(NOW);

    expect(state.deletedIds).toEqual([]);
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(summary.scanned).toBe(0);
  });

  it("SKIPS the delete when a post re-attaches mid-sweep — the in-tx re-check saves the media", async () => {
    state.videos = [
      {
        id: "v-race",
        storagePath: "videos/v-race.mp4",
        thumbnailPath: "thumbs/v-race.jpg",
        // Orphaned at SCAN time → findMany includes it…
        createdAt: new Date(NOW.getTime() - 48 * HOUR),
        postRefs: 0,
        unifiedRefs: 0,
      },
    ];
    // …but a re-attach commits exactly as the delete tx opens.
    state.onTxOpen = () => {
      const v = findVideo("v-race");
      if (v) v.postRefs = 1;
    };

    const summary = await sweepOrphanedVideos(NOW);

    // The row is NOT deleted and — critically — NO storage object is destroyed,
    // so the re-attached post keeps its media.
    expect(state.deletedIds).toEqual([]);
    expect(findVideo("v-race")).toBeDefined();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(summary).toEqual({
      scanned: 1,
      deleted: 0,
      skipped: 1,
      storageDeleted: 0,
      storageFailed: 0,
    });
  });

  it("still deletes the row when storage deletion fails, and counts the failure (best-effort)", async () => {
    state.videos = [
      {
        id: "v-badstore",
        storagePath: "videos/v-badstore.mp4",
        thumbnailPath: null,
        createdAt: new Date(NOW.getTime() - 48 * HOUR),
        postRefs: 0,
        unifiedRefs: 0,
      },
    ];
    deleteStorageObjectMock.mockRejectedValue(new Error("S3 down"));

    const summary = await sweepOrphanedVideos(NOW);

    // The row is reclaimed even though its object couldn't be removed (a
    // dangling object is cheaper than a stranded row).
    expect(state.deletedIds).toEqual(["v-badstore"]);
    expect(summary.deleted).toBe(1);
    expect(summary.storageDeleted).toBe(0);
    expect(summary.storageFailed).toBe(1);
  });

  it("processes a mixed batch: reclaims the true orphan, keeps the referenced and the young ones", async () => {
    state.videos = [
      {
        id: "orphan",
        storagePath: "videos/orphan.mp4",
        thumbnailPath: null,
        createdAt: new Date(NOW.getTime() - 96 * HOUR),
        postRefs: 0,
        unifiedRefs: 0,
      },
      {
        id: "referenced",
        storagePath: "videos/referenced.mp4",
        thumbnailPath: null,
        createdAt: new Date(NOW.getTime() - 96 * HOUR),
        postRefs: 2,
        unifiedRefs: 0,
      },
      {
        id: "young",
        storagePath: "videos/young.mp4",
        thumbnailPath: null,
        createdAt: new Date(NOW.getTime() - 2 * HOUR),
        postRefs: 0,
        unifiedRefs: 0,
      },
    ];

    const summary = await sweepOrphanedVideos(NOW);

    expect(state.deletedIds).toEqual(["orphan"]);
    expect(findVideo("referenced")).toBeDefined();
    expect(findVideo("young")).toBeDefined();
    expect(summary).toEqual({
      scanned: 1,
      deleted: 1,
      skipped: 0,
      storageDeleted: 1,
      storageFailed: 0,
    });
  });
});
