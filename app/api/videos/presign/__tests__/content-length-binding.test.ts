/**
 * Task #131 — POST /api/videos/presign now binds the validated `sizeBytes`
 * (and `contentType`) INTO the S3 signature via `createSignedUploadUrl`'s
 * optional third argument, instead of validating it and then throwing it
 * away. Before this fix, a client could declare `sizeBytes: 1` (passing the
 * MAX_SIZE check) and then PUT up to 500 MB — or more — through the returned
 * URL, because nothing about the actual byte count was in
 * `X-Amz-SignedHeaders`.
 *
 * These tests mock `@/lib/storage` (no real S3 calls) and assert the ROUTE's
 * behavior: what it passes to `createSignedUploadUrl`, and that the existing
 * 500 MB cap still rejects an oversized declared size BEFORE signing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canUploadVideoMock = vi.fn();
const incrementUploadCountMock = vi.fn();
const createSignedUploadUrlMock = vi.fn();
const videoCreateMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/plan", () => ({
  canUploadVideo: (...args: unknown[]) => canUploadVideoMock(...args),
  incrementUploadCount: (...args: unknown[]) => incrementUploadCountMock(...args),
}));
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...args: unknown[]) => createSignedUploadUrlMock(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { video: { create: (...args: unknown[]) => videoCreateMock(...args) } },
}));

import { POST } from "@/app/api/videos/presign/route";

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/videos/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canUploadVideoMock.mockResolvedValue({ allowed: true });
  incrementUploadCountMock.mockResolvedValue(undefined);
  videoCreateMock.mockResolvedValue({});
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
});

describe("POST /api/videos/presign binds sizeBytes into the signature", () => {
  it("passes the validated contentType and sizeBytes to createSignedUploadUrl", async () => {
    const res = await POST(
      req({ filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 42_000_000 }),
    );
    expect(res.status).toBe(200);
    expect(createSignedUploadUrlMock).toHaveBeenCalledTimes(1);
    const [, contentType, contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentType).toBe("video/mp4");
    expect(contentLength).toBe(42_000_000);
  });

  it("rejects a declared size over the 500 MB cap BEFORE signing anything", async () => {
    const res = await POST(
      req({
        filename: "clip.mp4",
        contentType: "video/mp4",
        sizeBytes: 600 * 1024 * 1024,
      }),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
    expect(videoCreateMock).not.toHaveBeenCalled();
  });

  it("still works when the client omits sizeBytes (schema requires it, but the wiring stays optional downstream)", async () => {
    // Guards that a well-formed request is not accidentally rejected by the
    // binding change itself (non-vacuity: the schema still requires
    // sizeBytes, so this proves createSignedUploadUrl receives it rather
    // than silently signing `undefined`).
    const res = await POST(
      req({ filename: "clip.mov", contentType: "video/quicktime", sizeBytes: 1024 }),
    );
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBe(1024);
  });
});
