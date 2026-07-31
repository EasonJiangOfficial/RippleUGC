/**
 * Task #131 — POST /api/portfolio/upload-url now binds the validated
 * `sizeBytes` into the S3 signature instead of only checking it against the
 * per-kind cap (25 MB image / 100 MB video) and discarding it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const createSignedUploadUrlMock = vi.fn();
const limitUploadUrlMock = vi.fn();

vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...args: unknown[]) => createSignedUploadUrlMock(...args),
}));
vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitUploadUrl: (...args: unknown[]) => limitUploadUrlMock(...args),
}));

import { POST } from "@/app/api/portfolio/upload-url/route";

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/portfolio/upload-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  limitUploadUrlMock.mockResolvedValue({ allowed: true });
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
});

describe("POST /api/portfolio/upload-url binds sizeBytes into the signature", () => {
  it("passes the declared sizeBytes through for an image", async () => {
    const res = await POST(
      req({ filename: "a.jpg", contentType: "image/jpeg", sizeBytes: 5_000_000 }),
    );
    expect(res.status).toBe(200);
    const [, contentType, contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentType).toBe("image/jpeg");
    expect(contentLength).toBe(5_000_000);
  });

  it("rejects an image over the 25 MB cap before signing", async () => {
    const res = await POST(
      req({ filename: "a.jpg", contentType: "image/jpeg", sizeBytes: 26 * 1024 * 1024 }),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("rejects a video over the 100 MB cap before signing", async () => {
    const res = await POST(
      req({ filename: "a.mp4", contentType: "video/mp4", sizeBytes: 101 * 1024 * 1024 }),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("allows a video within its own (higher) cap", async () => {
    const res = await POST(
      req({ filename: "a.mp4", contentType: "video/mp4", sizeBytes: 99 * 1024 * 1024 }),
    );
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBe(99 * 1024 * 1024);
  });
});
