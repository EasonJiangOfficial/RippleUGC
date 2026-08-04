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
const deleteStorageObjectMock = vi.fn();
const objectExistsMock = vi.fn();
const listMultipartPartsMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/storage", () => ({
  abortMultipartUpload: (...args: unknown[]) => abortMultipartUploadMock(...args),
  deleteStorageObject: (...args: unknown[]) => deleteStorageObjectMock(...args),
  objectExists: (...args: unknown[]) => objectExistsMock(...args),
  listMultipartParts: (...args: unknown[]) => listMultipartPartsMock(...args),
  // The real predicate, not a stub: it moved into `lib/storage` so the lesson
  // abort route could share it, and the completed-upload race below turns on
  // classifying `NoSuchUpload` correctly. A mock that got this wrong would
  // make these tests pass while the route leaked billable objects.
  isNoSuchUploadError: (err: unknown) => {
    const e = err as {
      name?: string;
      Code?: string;
      $metadata?: { httpStatusCode?: number };
    } | null;
    return (
      e?.name === "NoSuchUpload" ||
      e?.Code === "NoSuchUpload" ||
      e?.$metadata?.httpStatusCode === 404
    );
  },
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
  deleteStorageObjectMock.mockResolvedValue(undefined);
  // Default: the key is provably gone after a clean abort.
  objectExistsMock.mockResolvedValue(false);
  // Default: abort left no billable parts behind.
  listMultipartPartsMock.mockResolvedValue([]);
});

describe("aborting frees the billable parts", () => {
  it("calls AbortMultipartUpload with the row's storage path and the given uploadId", async () => {
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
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

describe("the completed-upload race, and the orphan it can leave", () => {
  /** S3's shape when the multipart upload no longer exists. */
  const noSuchUpload = Object.assign(new Error("The specified upload does not exist."), {
    name: "NoSuchUpload",
    $metadata: { httpStatusCode: 404 },
  });

  it("deletes the finished OBJECT when the upload already completed", async () => {
    // Cancel landed between the last part and CompleteMultipartUpload winning.
    // AbortMultipartUpload frees nothing here — the cleanup verb is DeleteObject.
    abortMultipartUploadMock.mockRejectedValue(noSuchUpload);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
    expect(deleteStorageObjectMock).toHaveBeenCalledWith("u1/vid1.mov");
    // Storage is provably clear, so releasing the row is safe.
    expect(videoDeleteManyMock).toHaveBeenCalled();
  });

  it("KEEPS the Video row when the object survives — the row is the only pointer to the key", async () => {
    // The regression this pins: deleting the row here converts a tracked,
    // recoverable orphan into an invisible one. Nothing else in the system
    // records that S3 key — AbortIncompleteMultipartUpload ignores completed
    // objects, and every other cleanup path starts from a Video row. Leaking a
    // small DB row is strictly better than leaking a 500 MB billed object.
    abortMultipartUploadMock.mockRejectedValue(noSuchUpload);
    deleteStorageObjectMock.mockRejectedValue(new Error("s3 unavailable"));
    // The delete failing is not itself the danger — an object genuinely
    // REMAINING is. Those are separate facts, and only the verification below
    // establishes the second one.
    objectExistsMock.mockResolvedValue(true);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(videoDeleteManyMock).not.toHaveBeenCalled();
    // Still a 200 — the user's cancel DID happen, and a successful cancel must
    // never surface as an error toast. The honest detail rides in the body.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });

  it("still propagates a genuine abort failure instead of silently deleting the row", async () => {
    // Not NoSuchUpload: the parts may still be live and billable, so this must
    // NOT be swallowed as a successful cancel.
    abortMultipartUploadMock.mockRejectedValue(
      Object.assign(new Error("AccessDenied"), { name: "AccessDenied" }),
    );

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(videoDeleteManyMock).not.toHaveBeenCalled();
  });
});

describe("storageCleared is proven, never assumed", () => {
  const noSuchUpload = Object.assign(new Error("no such upload"), {
    name: "NoSuchUpload",
    $metadata: { httpStatusCode: 404 },
  });

  it("verifies the key is actually gone even when AbortMultipartUpload succeeded", async () => {
    // A successful abort does not by itself prove no object sits at the key.
    // The flag gates an irreversible delete of the only pointer to it, so it
    // has to be established rather than defaulted.
    await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(objectExistsMock).toHaveBeenCalledWith("u1/vid1.mov");
  });

  it("keeps the row when an object still sits at the key after a 'successful' abort", async () => {
    abortMultipartUploadMock.mockResolvedValue(undefined);
    objectExistsMock.mockResolvedValue(true);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(videoDeleteManyMock).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });

  it("fails CLOSED when the verification itself errors", async () => {
    // A throttled or broken HeadObject must never read as "absent" — that is
    // precisely how a billed object would lose its last pointer.
    objectExistsMock.mockRejectedValue(new Error("throttled"));

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(videoDeleteManyMock).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });

  it("releases the row after the completed-object path only once the key verifies absent", async () => {
    abortMultipartUploadMock.mockRejectedValue(noSuchUpload);
    deleteStorageObjectMock.mockResolvedValue(undefined);
    objectExistsMock.mockResolvedValue(false);
  // Default: abort left no billable parts behind.
  listMultipartPartsMock.mockResolvedValue([]);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(deleteStorageObjectMock).toHaveBeenCalledWith("u1/vid1.mov");
    expect(videoDeleteManyMock).toHaveBeenCalled();
    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
  });
});

describe("parts are billed separately from the object, and are proven too", () => {
  const noSuchUpload = Object.assign(new Error("no such upload"), {
    name: "NoSuchUpload",
    $metadata: { httpStatusCode: 404 },
  });

  it("checks for leftover parts, not just the object", async () => {
    // HeadObject cannot see multipart parts — they are not objects. A clean
    // HeadObject therefore proves nothing about part storage.
    await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(listMultipartPartsMock).toHaveBeenCalledWith("u1/vid1.mov", "upload-1");
  });

  it("keeps the row when parts survive an apparently successful abort", async () => {
    // AWS documents this: parts still in flight can land AFTER abort returns
    // success. The object is absent, so an object-only check would have
    // released the row while part storage kept billing.
    objectExistsMock.mockResolvedValue(false);
    listMultipartPartsMock.mockResolvedValue([{ partNumber: 1, etag: '"e1"' }]);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(videoDeleteManyMock).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });

  it("retries the abort exactly once when parts remain, and releases if that clears them", async () => {
    objectExistsMock.mockResolvedValue(false);
    listMultipartPartsMock
      .mockResolvedValueOnce([{ partNumber: 1, etag: '"e1"' }])
      .mockResolvedValueOnce([]);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    // Once for the original abort, once for the documented retry — bounded.
    expect(abortMultipartUploadMock).toHaveBeenCalledTimes(2);
    expect(videoDeleteManyMock).toHaveBeenCalled();
    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
  });

  it("treats NoSuchUpload from the part listing as clear, not as a failure", async () => {
    // The upload is gone, so nothing is accruing. This must not be mistaken
    // for an unreadable list.
    listMultipartPartsMock.mockRejectedValue(noSuchUpload);

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
    expect(videoDeleteManyMock).toHaveBeenCalled();
  });

  it("fails CLOSED when the part listing is unreadable", async () => {
    listMultipartPartsMock.mockRejectedValue(new Error("throttled"));

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));

    expect(videoDeleteManyMock).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });
});
