/**
 * The cancel path's server half.
 *
 * `AbortMultipartUpload` is not housekeeping: parts already pushed to an
 * incomplete multipart upload are stored and BILLED by S3 indefinitely, and
 * they do not appear in an object listing, so the charge accrues invisibly.
 * A cancel button without this call would turn every cancelled 222 MB upload
 * into permanent silent cost.
 *
 * Also pinned here: the key is read from the `Video` row scoped to the session
 * user, never from the request body — otherwise one user could name (and
 * destroy) another user's in-flight upload.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const abortMultipartUploadMock = vi.fn();
const videoFindFirstMock = vi.fn();
const videoDeleteManyMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/storage", () => ({
  abortMultipartUpload: (...args: unknown[]) => abortMultipartUploadMock(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findFirst: (...args: unknown[]) => videoFindFirstMock(...args),
      deleteMany: (...args: unknown[]) => videoDeleteManyMock(...args),
    },
  },
}));

import { POST } from "@/app/api/videos/multipart/abort/route";

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/videos/multipart/abort", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  videoFindFirstMock.mockResolvedValue({ id: "vid1", storagePath: "u1/vid1.mov" });
  videoDeleteManyMock.mockResolvedValue({ count: 1 });
  abortMultipartUploadMock.mockResolvedValue(undefined);
});

describe("aborting frees the billable parts", () => {
  it("calls AbortMultipartUpload with the row's storage path and the given uploadId", async () => {
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true });
    expect(abortMultipartUploadMock).toHaveBeenCalledWith("u1/vid1.mov", "upload-1");
  });

  it("deletes the pre-created Video row so a cancel leaves no dangling record", async () => {
    await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    const where = (videoDeleteManyMock.mock.calls[0][0] as { where: Record<string, unknown> })
      .where;
    expect(where).toMatchObject({ id: "vid1", userId: "u1" });
    // Narrow: never delete a video that is already in use somewhere.
    expect(where.scheduledPosts).toEqual({ none: {} });
    expect(where.unifiedVideos).toEqual({ none: {} });
  });

  it("still reports success if the row cleanup fails — the storage charge is already freed", async () => {
    videoDeleteManyMock.mockRejectedValue(new Error("db down"));
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(200);
    expect(abortMultipartUploadMock).toHaveBeenCalledTimes(1);
  });
});

describe("ownership", () => {
  it("looks the video up scoped to the session user", async () => {
    await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    const arg = videoFindFirstMock.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(arg.where).toEqual({ id: "vid1", userId: "u1" });
  });

  it("never aborts anything when the video is not the caller's", async () => {
    videoFindFirstMock.mockResolvedValue(null);
    const res = await POST(req({ videoId: "someone-elses", uploadId: "upload-1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: false });
    expect(abortMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("requires a session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response("unauthorized", { status: 401 }),
    });
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(401);
    expect(abortMultipartUploadMock).not.toHaveBeenCalled();
  });
});

describe("idempotence", () => {
  it("does not error on a double-cancel — the user clicked X, they should not see a failure", async () => {
    videoFindFirstMock.mockResolvedValue(null);
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(200);
  });

  it("rejects a malformed body with 400 rather than aborting something arbitrary", async () => {
    const res = await POST(req({ videoId: "", uploadId: "upload-1" }));
    expect(res.status).toBe(400);
    expect(abortMultipartUploadMock).not.toHaveBeenCalled();
  });
});
