/**
 * Task #131 — POST /api/sapient/upload-url never had a server-side size cap
 * at all (the client didn't even declare one). This adds an optional
 * `sizeBytes` bound to a 500 MB default cap (marked UNCONFIRMED in source —
 * needs an owner decision) and binds it into the S3 signature when supplied,
 * while staying backward compatible for a caller that omits it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSapientAccessMock = vi.fn();
const createSignedUploadUrlMock = vi.fn();
const createSignedDownloadUrlMock = vi.fn();

vi.mock("@/lib/sapient/access", () => ({
  requireSapientAccess: () => requireSapientAccessMock(),
}));
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...args: unknown[]) => createSignedUploadUrlMock(...args),
  createSignedDownloadUrl: (...args: unknown[]) => createSignedDownloadUrlMock(...args),
}));

import { POST } from "@/app/api/sapient/upload-url/route";

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/sapient/upload-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSapientAccessMock.mockResolvedValue({ userId: "u1", error: null });
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
  createSignedDownloadUrlMock.mockResolvedValue("https://s3.example/signed-get");
});

describe("POST /api/sapient/upload-url binds sizeBytes when supplied", () => {
  it("passes sizeBytes through to createSignedUploadUrl", async () => {
    const res = await POST(
      req({ filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 10_000_000 }),
    );
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBe(10_000_000);
  });

  it("rejects a declared size over the 500 MB cap before signing", async () => {
    const res = await POST(
      req({
        filename: "clip.mp4",
        contentType: "video/mp4",
        sizeBytes: 600 * 1024 * 1024,
      }),
    );
    expect(res.status).toBe(400);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("still works when an old caller omits sizeBytes entirely (backward compat)", async () => {
    const res = await POST(req({ filename: "clip.mp4", contentType: "video/mp4" }));
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBeUndefined();
  });
});
