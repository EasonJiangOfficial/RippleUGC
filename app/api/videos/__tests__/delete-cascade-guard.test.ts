/**
 * `DELETE /api/videos?id=` must not destroy posts through the cascade.
 *
 * `ScheduledPost.video` is `onDelete: Cascade` (prisma/schema.prisma), so the
 * Video row is a back door to every post that points at it. Deleting a video
 * used to answer `{"success":true}` and silently take a SCHEDULED post — its
 * targets and its PostLogs with it — while the delayed BullMQ publish job
 * stayed in Redis to fire later into a post that no longer exists.
 *
 * These tests drive the guard from the OUTSIDE (the exported DELETE), and each
 * one asserts the two things that matter together: the 409 AND that nothing
 * destructive ran. A guard that returns 409 after `deleteVideoObject` has
 * already deleted the bytes is not a guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const videoFindFirstMock = vi.fn();
const videoDeleteMock = vi.fn();
const scheduledPostCountMock = vi.fn();
const postTargetCountMock = vi.fn();
const deleteVideoObjectMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const deleteStorageObjectsMock = vi.fn();
const listStorageObjectsMock = vi.fn();
const revokeReviewLinksForVideoMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/storage", () => ({
  deleteVideoObject: (...a: unknown[]) => deleteVideoObjectMock(...a),
  deleteStorageObject: (...a: unknown[]) => deleteStorageObjectMock(...a),
  deleteStorageObjects: (...a: unknown[]) => deleteStorageObjectsMock(...a),
  listStorageObjects: (...a: unknown[]) => listStorageObjectsMock(...a),
}));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: (...a: unknown[]) =>
    revokeReviewLinksForVideoMock(...a),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findFirst: (...a: unknown[]) => videoFindFirstMock(...a),
      findMany: vi.fn(),
      delete: (...a: unknown[]) => videoDeleteMock(...a),
    },
    scheduledPost: { count: (...a: unknown[]) => scheduledPostCountMock(...a) },
    postTarget: { count: (...a: unknown[]) => postTargetCountMock(...a) },
  },
}));

import { DELETE } from "@/app/api/videos/route";

function req(id = "vid1") {
  return new NextRequest(`https://rippleugc.com/api/videos?id=${id}`, {
    method: "DELETE",
  });
}

/**
 * The route fires its three counts in ONE `Promise.all`, so the mock has to
 * answer by WHICH question was asked rather than by call order. The parent
 * counts are told apart by the shape of the `status` filter: the live check
 * uses `in`, the attached check uses `notIn`.
 */
function countBy({ live = 0, attached = 0 }: { live?: number; attached?: number }) {
  scheduledPostCountMock.mockImplementation((args: unknown) => {
    const status = (args as { where: { status?: { in?: unknown[]; notIn?: unknown[] } } })
      .where.status;
    return Promise.resolve(status?.notIn ? attached : live);
  });
}

function expectNothingDestroyed() {
  expect(videoDeleteMock).not.toHaveBeenCalled();
  expect(deleteVideoObjectMock).not.toHaveBeenCalled();
  expect(revokeReviewLinksForVideoMock).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  videoFindFirstMock.mockResolvedValue({
    id: "vid1",
    storagePath: "u1/vid1.mp4",
    thumbnailPath: null,
    coverImagePath: null,
  });
  countBy({ live: 0, attached: 0 });
  postTargetCountMock.mockResolvedValue(0);
  videoDeleteMock.mockResolvedValue({ id: "vid1" });
  deleteVideoObjectMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  deleteStorageObjectsMock.mockResolvedValue(undefined);
  listStorageObjectsMock.mockResolvedValue([]);
  revokeReviewLinksForVideoMock.mockResolvedValue(undefined);
});

describe("DELETE /api/videos — the cascade cannot take a post the creator holds", () => {
  it("refuses when a SCHEDULED post is attached, and destroys nothing", async () => {
    // The blocker verbatim: not settled, not live, not in any status set the
    // old guard read — so the old code deleted it and the post went with it.
    countBy({ live: 0, attached: 1 });

    const res = await DELETE(req());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("video-attached-to-posts");
    expect(body.attachedPosts).toBe(1);
    expectNothingDestroyed();
  });

  it("names the count when several posts share the video", async () => {
    countBy({ live: 0, attached: 18 });

    const res = await DELETE(req());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("18 posts");
    expectNothingDestroyed();
  });

  it("still refuses a settled post with the published wording, not the new one", async () => {
    // The pre-existing 409 keeps its own message — a creator whose post is on
    // the internet is told a different thing from one whose post is queued.
    countBy({ live: 1, attached: 1 });

    const res = await DELETE(req());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("Published posts cannot be deleted");
    expectNothingDestroyed();
  });

  it("refuses while a target is being handed to a platform (PUBLISHING)", async () => {
    // The old check read `status: "PUBLISHED"` only, so a target mid-upload
    // did not block. `LIVE_POST_TARGET_STATUSES` includes PUBLISHING.
    countBy({ live: 0, attached: 1 });
    postTargetCountMock.mockResolvedValue(1);

    const res = await DELETE(req());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("Published posts cannot be deleted");
    expectNothingDestroyed();
  });

  it("asks the target question with BOTH live statuses", async () => {
    await DELETE(req());
    const where = postTargetCountMock.mock.calls[0][0].where;
    expect(where.status.in).toEqual(
      expect.arrayContaining(["PUBLISHING", "PUBLISHED"]),
    );
  });

  it("exempts only CANCELLED and REJECTED — a dismissed post does not lock the video", async () => {
    // `notIn`, not an allow-list of live statuses: a status added to the enum
    // later must block by default.
    await DELETE(req());
    const notIn = scheduledPostCountMock.mock.calls
      .map((c) => c[0].where.status?.notIn)
      .find(Boolean);
    expect([...notIn].sort()).toEqual(["CANCELLED", "REJECTED"]);
  });

  it("deletes normally when no post is attached", async () => {
    const res = await DELETE(req());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(revokeReviewLinksForVideoMock).toHaveBeenCalledWith("vid1");
    expect(deleteVideoObjectMock).toHaveBeenCalledWith("u1/vid1.mp4");
    expect(videoDeleteMock).toHaveBeenCalledWith({ where: { id: "vid1" } });
  });
});
