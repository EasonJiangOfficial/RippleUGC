/**
 * publishing-07 — DELETE /api/posts/[id] deletes the post's VIDEO, and the
 * video's cascade deletes every other post that uses it.
 *
 * app/api/posts/[id]/route.ts deleteHandler ends with
 *   deleteVideoObject(post.video.storagePath) → scheduledPost.delete →
 *   prisma.video.delete({ where: { id: post.video.id } }).catch(() => {})
 * with no check that another ScheduledPost references the same video.
 * `ScheduledPost.video` is `onDelete: Cascade`, so the sibling rows, their
 * targets and their PostLogs vanish; their delayed jobs stay in Redis and
 * later log "Post … not found (deleted?) — skipping". Nothing tells the creator.
 *
 * Black-box (lane `publishing`, B9): 18 SCHEDULED posts shared one video;
 * DELETE of one → `{"success":true}`; the video row is gone and
 * `scheduledPost.count({ videoId })` is 0 — 17 scheduled posts destroyed.
 */
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ videoDeleted: false, objectDeleted: false, postDeleted: false }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: "u1", error: null }) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: async () => ({
        id: "p1", userId: "u1", status: "SCHEDULED", videoId: "v-shared", publishJobId: "job-p1", premiumRail: false,
        publishHandoff: null, scheduledAt: new Date(Date.now() + 3_600_000), creativePhase: "NOT_STARTED",
        video: { id: "v-shared", storagePath: "videos/u1/shared.mp4" },
        engagementSessions: [], plannedEditRequests: [],
        _count: { targets: 1, plannedEditRequests: 0, editAssets: 0 },
      }),
      // A SECOND scheduled post uses the same video.
      count: async () => 1,
      delete: async () => { state.postDeleted = true; return {}; },
    },
    video: { delete: async () => { state.videoDeleted = true; return {}; } },
    postTarget: { count: async () => 0 },
    user: { findUnique: async () => ({ plan: "MAX" }) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
  },
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { getJob: async () => null },
  cancelPostReminderJob: async () => {},
}));
vi.mock("@/lib/storage", () => ({
  deleteVideoObject: async () => { state.objectDeleted = true; },
  deleteStorageObject: async () => {},
  createSignedDownloadUrl: async () => "",
  getPublicUrl: (p: string) => p,
}));
vi.mock("@/lib/review-link/token", () => ({ revokeReviewLinksForVideo: async () => {} }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));

const route = await import("@/app/api/posts/[id]/route");

describe("publishing-07: deleting one post must not delete a video another scheduled post still uses", () => {
  it("keeps the shared video row and its storage object", async () => {
    const res = await route.DELETE(
      new NextRequest("http://localhost/api/posts/p1", { method: "DELETE" }),
      { params: Promise.resolve({ id: "p1" }) } as never,
    );
    expect([200, 409]).toContain(res.status);
    expect(state.videoDeleted).toBe(false);
    expect(state.objectDeleted).toBe(false);
  });
});
