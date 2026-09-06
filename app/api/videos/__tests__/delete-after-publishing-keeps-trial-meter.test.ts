/**
 * REGRESSION — "publish, delete while it is still PUBLISHING, and the trial
 * meter gives the post back".
 *
 * The trial meter is a LIVE COUNT of ScheduledPost rows in
 * TRIAL_COUNTED_POST_STATUSES (lib/trial-posts.ts), not an append-only counter,
 * and `ScheduledPost.video` is `onDelete: Cascade`. So deleting a video deletes
 * its posts and the meter drops. `DELETE /api/videos` already knew that and
 * already refused for PUBLISHED / PARTIALLY_PUBLISHED — but not for PUBLISHING.
 *
 * ⚠️ PUBLISHING IS NOT A MILLISECOND RACE. The parent post stays PUBLISHING for
 * the WHOLE fan-out: the worker claims and publishes each PostTarget one at a
 * time (worker/index.ts), and `publish-summary.ts` keeps the parent at
 * PUBLISHING while any target is still processing. A post with target 1 LIVE on
 * TikTok and target 2 awaiting async confirmation sits there for minutes to
 * hours — the stuck-target sweep's quiet period alone is 3 minutes. Throughout
 * that window the old guard counted 0 settled posts and let the delete through,
 * cascading away a post whose video is already on the internet.
 *
 * That makes it self-serve, repeatable and unlimited: publish, delete mid-flight,
 * meter drops, post again, forever, on a free trial.
 *
 * THE MEASURE OF CONSUMPTION IS `PostTarget.status = PUBLISHED` — content that
 * demonstrably reached a platform. The parent's status is a summary that lags it.
 * TRIAL_COUNTED_POST_STATUSES is deliberately NOT widened here: it is shared with
 * lib/pay-cycle-service.ts to answer "did this post go out?", and counting
 * PUBLISHING there would bill for a publish that fails seconds later.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockVideoFindFirst = vi.fn();
const mockVideoDelete = vi.fn();
const mockScheduledPostCount = vi.fn();
const mockPostTargetCount = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findFirst: (...a: unknown[]) => mockVideoFindFirst(...a),
      delete: (...a: unknown[]) => mockVideoDelete(...a),
      findMany: vi.fn(),
    },
    scheduledPost: { count: (...a: unknown[]) => mockScheduledPostCount(...a) },
    postTarget: { count: (...a: unknown[]) => mockPostTargetCount(...a) },
  },
}));

const mockDeleteStorageObject = vi.fn();
vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => mockDeleteStorageObject(...a),
  // The Video's own object now goes through `deleteVideoObject` (the original
  // PLUS the derived Instagram-compat sibling that no column stores). Routed
  // to the SAME spy, so every assertion below still sees the original's key.
  deleteVideoObject: (...a: unknown[]) => mockDeleteStorageObject(...a),
  // The DELETE handler sweeps the whole `covers/<user>/<video>` PREFIX, not
  // one key — an uploaded cover now has an uncropped `.src` original and one
  // rendered object per framing beside it. Empty by default so every case in
  // this file keeps the behaviour it was written for.
  listStorageObjects: mockListStorageObjects,
  deleteStorageObjects: mockDeleteStorageObjects,
}));

const mockListStorageObjects = vi.hoisted(() =>
  vi.fn(async (_prefix: string, _max?: number) => [] as { key: string }[]),
);
const mockDeleteStorageObjects = vi.hoisted(() =>
  vi.fn(async (_keys: string[]) => ({ deleted: 0, errors: [] })),
);

const mockRevokeReviewLinks = vi.fn();
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: (...a: unknown[]) => mockRevokeReviewLinks(...a),
}));

import { DELETE } from "@/app/api/videos/route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockVideoFindFirst.mockResolvedValue({
    id: "vid_1",
    storagePath: "s3://bucket/vid_1.mp4",
    thumbnailPath: null,
  });
  mockVideoDelete.mockResolvedValue({ id: "vid_1" });
  mockDeleteStorageObject.mockResolvedValue(undefined);
  mockRevokeReviewLinks.mockResolvedValue(undefined);
  // Nothing settled, nothing live — the deletable baseline.
  mockScheduledPostCount.mockResolvedValue(0);
  mockPostTargetCount.mockResolvedValue(0);
});

function del() {
  const req = new NextRequest("http://localhost/api/videos?id=vid_1", {
    method: "DELETE",
  });
  return DELETE(req, { params: Promise.resolve({}) } as never);
}

describe("deleting a video never gives a trial post back", () => {
  it("refuses while a target is already PUBLISHED and the parent is still PUBLISHING", async () => {
    // The exploit window: the parent has NOT settled, so the old settled-status
    // count sees nothing — but a target is live on a platform right now.
    mockScheduledPostCount.mockResolvedValue(0);
    mockPostTargetCount.mockResolvedValue(1);

    const res = await del();

    expect(res.status).toBe(409);
    expect(mockVideoDelete).not.toHaveBeenCalled();
    // The refusal must cost nothing: no storage gone, no links revoked.
    expect(mockDeleteStorageObject).not.toHaveBeenCalled();
    expect(mockRevokeReviewLinks).not.toHaveBeenCalled();
  });

  it("counts LIVE targets under this video, not merely settled parents", async () => {
    // ⛳ WIDENED, NOT WEAKENED (publishing-08). This used to pin the literal
    // `status: "PUBLISHED"`, which missed a target being handed to a platform
    // RIGHT NOW. The route reads the shared `LIVE_POST_TARGET_STATUSES`
    // (lib/posts/live-publication.ts) — PUBLISHING and PUBLISHED — so PUBLISHED
    // is still counted and the window either side of it is too.
    mockPostTargetCount.mockResolvedValue(1);
    await del();

    expect(mockPostTargetCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          scheduledPost: expect.objectContaining({ videoId: "vid_1" }),
          status: { in: expect.arrayContaining(["PUBLISHING", "PUBLISHED"]) },
        }),
      }),
    );
  });

  it("still refuses a settled parent — the original guard is intact", async () => {
    mockScheduledPostCount.mockResolvedValue(1);
    mockPostTargetCount.mockResolvedValue(0);

    expect((await del()).status).toBe(409);
    expect(mockVideoDelete).not.toHaveBeenCalled();
  });

  it("still deletes a video whose posts never went anywhere", async () => {
    const res = await del();

    expect(res.status).toBe(200);
    expect(mockVideoDelete).toHaveBeenCalledWith({ where: { id: "vid_1" } });
  });
});
