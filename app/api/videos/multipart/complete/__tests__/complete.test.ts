/**
 * Assembling the uploaded parts into the final object.
 *
 * The behaviour worth pinning is the ETag fallback. A cross-origin XHR can only
 * read the `ETag` response header if the bucket's CORS config lists it in
 * `ExposeHeaders`; when it does not, the browser hands back `null` with no
 * error at all. A design that trusted the client's ETag list would therefore
 * depend on a bucket setting that cannot be verified from application code, and
 * would fail confusingly if it were ever changed. So this route treats the
 * client's list as a hint and asks S3 (`ListParts`) whenever it is incomplete.
 *
 * Also pinned: on any failure the multipart upload is aborted, because
 * unassembled parts are billed indefinitely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const completeMultipartUploadMock = vi.fn();
const listMultipartPartsMock = vi.fn();
const abortMultipartUploadMock = vi.fn();
const videoFindFirstMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/storage", () => ({
  completeMultipartUpload: (...args: unknown[]) => completeMultipartUploadMock(...args),
  listMultipartParts: (...args: unknown[]) => listMultipartPartsMock(...args),
  abortMultipartUpload: (...args: unknown[]) => abortMultipartUploadMock(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { video: { findFirst: (...args: unknown[]) => videoFindFirstMock(...args) } },
}));

import { POST } from "@/app/api/videos/multipart/complete/route";

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/videos/multipart/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  videoFindFirstMock.mockResolvedValue({ id: "vid1", storagePath: "u1/vid1.mov" });
  completeMultipartUploadMock.mockResolvedValue(undefined);
  abortMultipartUploadMock.mockResolvedValue(undefined);
  listMultipartPartsMock.mockResolvedValue([
    { partNumber: 1, etag: '"s3-1"' },
    { partNumber: 2, etag: '"s3-2"' },
  ]);
});

describe("using the client's ETags when they are complete", () => {
  it("completes with exactly the parts the client reported", async () => {
    const res = await POST(
      req({
        videoId: "vid1",
        uploadId: "upload-1",
        parts: [
          { partNumber: 1, etag: '"c-1"' },
          { partNumber: 2, etag: '"c-2"' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ videoId: "vid1" });
    expect(listMultipartPartsMock).not.toHaveBeenCalled();
    expect(completeMultipartUploadMock).toHaveBeenCalledWith("u1/vid1.mov", "upload-1", [
      { partNumber: 1, etag: '"c-1"' },
      { partNumber: 2, etag: '"c-2"' },
    ]);
  });
});

describe("falling back to S3 when the browser could not read ETags", () => {
  it("asks ListParts when any ETag is null (bucket CORS without ExposeHeaders)", async () => {
    const res = await POST(
      req({
        videoId: "vid1",
        uploadId: "upload-1",
        parts: [
          { partNumber: 1, etag: null },
          { partNumber: 2, etag: null },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(listMultipartPartsMock).toHaveBeenCalledWith("u1/vid1.mov", "upload-1");
    expect(completeMultipartUploadMock).toHaveBeenCalledWith("u1/vid1.mov", "upload-1", [
      { partNumber: 1, etag: '"s3-1"' },
      { partNumber: 2, etag: '"s3-2"' },
    ]);
  });

  it("asks ListParts when even ONE ETag is missing, not just when all are", async () => {
    await POST(
      req({
        videoId: "vid1",
        uploadId: "upload-1",
        parts: [
          { partNumber: 1, etag: '"c-1"' },
          { partNumber: 2, etag: null },
        ],
      }),
    );
    expect(listMultipartPartsMock).toHaveBeenCalledTimes(1);
  });

  it("asks ListParts when the client sends no parts at all", async () => {
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(200);
    expect(listMultipartPartsMock).toHaveBeenCalledTimes(1);
  });

  it("treats a blank ETag string as missing rather than sending S3 garbage", async () => {
    await POST(
      req({
        videoId: "vid1",
        uploadId: "upload-1",
        parts: [{ partNumber: 1, etag: "   " }],
      }),
    );
    expect(listMultipartPartsMock).toHaveBeenCalledTimes(1);
  });

  it("409s rather than completing when S3 holds no parts either", async () => {
    listMultipartPartsMock.mockResolvedValue([]);
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(409);
    expect(completeMultipartUploadMock).not.toHaveBeenCalled();
  });
});

describe("ownership", () => {
  it("reads the storage key from the caller's own Video row, never from the body", async () => {
    await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(videoFindFirstMock.mock.calls[0][0]).toMatchObject({
      where: { id: "vid1", userId: "u1" },
    });
  });

  it("404s on someone else's video and completes nothing", async () => {
    videoFindFirstMock.mockResolvedValue(null);
    const res = await POST(req({ videoId: "not-mine", uploadId: "upload-1" }));
    expect(res.status).toBe(404);
    expect(completeMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("requires a session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response("unauthorized", { status: 401 }),
    });
    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(401);
    expect(completeMultipartUploadMock).not.toHaveBeenCalled();
  });
});

describe("failure aborts the upload so parts stop billing", () => {
  it("aborts when CompleteMultipartUpload fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    completeMultipartUploadMock.mockRejectedValue(new Error("InvalidPart"));

    const res = await POST(
      req({ videoId: "vid1", uploadId: "upload-1", parts: [{ partNumber: 1, etag: '"c-1"' }] }),
    );
    expect(res.status).toBe(500);
    expect(abortMultipartUploadMock).toHaveBeenCalledWith("u1/vid1.mov", "upload-1");
    logged.mockRestore();
  });

  it("aborts when ListParts itself fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    listMultipartPartsMock.mockRejectedValue(new Error("ListParts exploded"));

    const res = await POST(req({ videoId: "vid1", uploadId: "upload-1" }));
    expect(res.status).toBe(500);
    expect(abortMultipartUploadMock).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("does not let a failing abort mask the real error in the logs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    completeMultipartUploadMock.mockRejectedValue(new Error("InvalidPart"));
    abortMultipartUploadMock.mockRejectedValue(new Error("abort also failed"));

    const res = await POST(
      req({ videoId: "vid1", uploadId: "upload-1", parts: [{ partNumber: 1, etag: '"c-1"' }] }),
    );
    expect(res.status).toBe(500);
    const seen = logged.mock.calls.map((c) => String(c[1] ?? "")).join(" | ");
    expect(seen).toMatch(/InvalidPart/);
    expect(seen).not.toMatch(/abort also failed/);
    logged.mockRestore();
  });
});
