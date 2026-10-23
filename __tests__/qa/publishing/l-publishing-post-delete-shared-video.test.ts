/**
 * publishing-07 — deleting ONE post must never delete another post.
 *
 * `ScheduledPost.video` is `onDelete: Cascade`, and the DELETE handler used to
 * end with `deleteVideoObject → scheduledPost.delete → prisma.video.delete`
 * with no check that a sibling ScheduledPost pointed at the same video. Black
 * box (lane `publishing`, B9): 18 SCHEDULED posts sharing one video, one
 * DELETE, `{"success":true}`, and `scheduledPost.count({ videoId })` was 0 —
 * 17 posts, their targets and their PostLogs gone, their delayed BullMQ jobs
 * still in Redis firing into "[worker] Post … not found (deleted?) — skipping".
 *
 * BOTH directions are asserted here, because a guard that simply never deleted
 * the video would fix the cascade and orphan every storage object in the
 * product instead.
 *
 * ⚠️ This is NOT a copy of
 * `publishing-07-post-delete-destroys-sibling-posts.test.ts`. That one asserts
 * a single direction (a sibling exists → the video survives). This file owns
 * the OTHER direction, which is what stops the guard being "never delete a
 * video": with no sibling the video, its object and its review link must still
 * go. Both are needed; neither implies the other.
 *
 * (Until 2026-09-06 that other test also handed `{}` to the `$transaction`
 * callback, so the parent-lock cancel gate threw on `tx.$queryRaw` and the
 * request answered 500 without ever reaching the video tail it was written to
 * exercise. Its stub is complete now.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  /** How many OTHER scheduled posts point at this video. */
  siblings: 0,
  videoDeleted: false,
  objectDeleted: false,
  postDeleted: false,
  revoked: false,
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "u1", error: null }),
}));

const tx = {
  $queryRaw: async () => [{ id: "p1" }],
  scheduledPost: {
    // A real row always carries `publishTransport` (null = native publishing).
    // b233b4229 (#1643) made DELETE refuse anything but an exact null, at the
    // top read and again under the row lock, so a fixture without the column
    // answered the transport-owned 409 before the video tail ran.
    findUnique: async () => ({ status: "SCHEDULED", publishJobId: "job-p1", publishTransport: null }),
    update: async () => ({}),
  },
  postTarget: { findMany: async () => [] },
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: async () => ({
        id: "p1",
        userId: "u1",
        status: "SCHEDULED",
        videoId: "v-shared",
        publishJobId: "job-p1",
        publishTransport: null,
        premiumRail: false,
        publishHandoff: null,
        scheduledAt: new Date(Date.now() + 3_600_000),
        creativePhase: "NOT_STARTED",
        description: "a real post",
        hashtags: null,
        video: { id: "v-shared", storagePath: "videos/u1/shared.mp4" },
        engagementSessions: [],
        plannedEditRequests: [],
        _count: { targets: 1, plannedEditRequests: 0, editAssets: 0 },
      }),
      delete: async () => {
        state.postDeleted = true;
        return {};
      },
      // How many OTHER posts point at the video, asked FRESH next to the
      // decision instead of read from the top-of-handler `_count` (which used
      // to sit on the fixture above and defaulted to "no siblings" whenever it
      // was absent — the fail-open half of this same defect).
      count: async () => state.siblings,
    },
    video: {
      delete: async () => {
        state.videoDeleted = true;
        return {};
      },
    },
    postTarget: { count: async () => 0 },
    user: { findUnique: async () => ({ plan: "MAX" }) },
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  },
}));

vi.mock("@/lib/queue", () => ({
  postQueue: { getJob: async () => null },
  cancelPostReminderJob: async () => {},
}));
vi.mock("@/lib/storage", () => ({
  deleteVideoObject: async () => {
    state.objectDeleted = true;
  },
  deleteStorageObject: async () => {},
  createSignedDownloadUrl: async () => "",
  getPublicUrl: (p: string) => p,
}));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: async () => {
    state.revoked = true;
  },
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));

const route = await import("@/app/api/posts/[id]/route");

async function deletePost() {
  return route.DELETE(
    new NextRequest("http://localhost/api/posts/p1", { method: "DELETE" }),
    { params: Promise.resolve({ id: "p1" }) } as never,
  );
}

describe("publishing-07 — the shared-video cascade", () => {
  beforeEach(() => {
    state.videoDeleted = false;
    state.objectDeleted = false;
    state.postDeleted = false;
    state.revoked = false;
  });

  it("leaves the video, its object and its review link alone while a sibling post uses it", async () => {
    state.siblings = 1;
    const res = await deletePost();
    expect(res.status).toBe(200);
    expect(state.postDeleted).toBe(true);
    expect(
      state.videoDeleted,
      "Video is onDelete: Cascade — deleting the row deletes every sibling " +
        "ScheduledPost, their targets and their PostLogs",
    ).toBe(false);
    expect(state.objectDeleted).toBe(false);
    expect(state.revoked).toBe(false);
  });

  it("still deletes the video, its object and its review link when nothing else uses it", async () => {
    state.siblings = 0;
    const res = await deletePost();
    expect(res.status).toBe(200);
    expect(state.postDeleted).toBe(true);
    expect(state.videoDeleted).toBe(true);
    expect(state.objectDeleted).toBe(true);
    expect(state.revoked).toBe(true);
  });
});
