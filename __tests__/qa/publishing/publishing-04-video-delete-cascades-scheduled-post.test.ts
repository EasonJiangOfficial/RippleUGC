/**
 * publishing-04 — deleting a video silently deletes the SCHEDULED posts that use it.
 *
 * `ScheduledPost.video` is `onDelete: Cascade` (prisma/schema.prisma) and
 * DELETE /api/videos?id= refuses only when a post is PUBLISHED /
 * PARTIALLY_PUBLISHED (TRIAL_COUNTED_POST_STATUSES) or a target is PUBLISHED.
 * A video referenced by a SCHEDULED post with a live BullMQ job is deleted with
 * `{ success: true }`; the post row, its targets and its PostLogs vanish, the
 * delayed job fires into "Post … not found (deleted?) — skipping", and the
 * creator is told nothing (no bell, no email, no 409).
 *
 * Black-box (lane `publishing`, E1): post +60s, `prisma.video.delete` →
 * the row is gone; worker log "[worker] Post <id> not found (deleted?) — skipping".
 */
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

const deleted = vi.hoisted(() => ({ video: false }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: "u1", error: null }) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findFirst: async () => ({ id: "v1", storagePath: "videos/u1/v1.mp4", thumbnailPath: null, coverImagePath: null }),
      delete: async () => { deleted.video = true; return {}; },
    },
    // ONE SCHEDULED POST WITH A LIVE publishJobId REFERENCES THE VIDEO — and
    // the count answers `in` AND `notIn`, the way the database does.
    //
    // This mock used to be `where?.status?.in?.includes("SCHEDULED") ? 1 : 0`,
    // which can only ever answer an `in` list. The guard that actually holds
    // this door asks the opposite question — `status: { notIn:
    // DISMISSED_POST_STATUSES }`, i.e. "is any post the creator still HOLDS
    // attached to this video", deliberately phrased as an exemption list so a
    // status added to the enum later blocks by default. Against the old mock
    // that call came back 0 and the test was red for a route that refuses
    // correctly. Evaluating the real predicate over a fixture row keeps the
    // assertions below unchanged and makes them mean what they say.
    scheduledPost: {
      count: async ({ where }: any) => {
        const status = "SCHEDULED";
        if (where?.videoId && where.videoId !== "v1") return 0;
        if (where?.status?.in) return where.status.in.includes(status) ? 1 : 0;
        if (where?.status?.notIn) return where.status.notIn.includes(status) ? 0 : 1;
        return 1;
      },
    },
    postTarget: { count: async () => 0 },
  },
}));
vi.mock("@/lib/storage", () => ({
  deleteVideoObject: vi.fn(async () => {}),
  deleteStorageObject: vi.fn(async () => {}),
  deleteStorageObjects: vi.fn(async () => {}),
  listStorageObjects: vi.fn(async () => []),
}));
vi.mock("@/lib/review-link/token", () => ({ revokeReviewLinksForVideo: vi.fn(async () => {}) }));

const route = await import("@/app/api/videos/route");

describe("publishing-04: a video with a SCHEDULED post is not deletable without a refusal", () => {
  it("DELETE /api/videos?id=v1 answers 409 and leaves the video (and the scheduled post) in place", async () => {
    const res = await route.DELETE(new NextRequest("http://localhost/api/videos?id=v1", { method: "DELETE" }));
    expect(res.status).toBe(409);
    expect(deleted.video).toBe(false);
  });
});
