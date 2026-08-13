/**
 * Task #131 — POST /api/help/screenshot never had a SERVER-side size cap;
 * only the client (`components/help/FeedbackForm.tsx`) checked file.size
 * before uploading. 5 MB matches that pre-existing, already-communicated UI
 * limit. The presigned PUT now binds it into the S3 signature.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const createSignedUploadUrlMock = vi.fn();

vi.mock("@/lib/session", () => ({ requireSession: () => requireSessionMock() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...args: unknown[]) => createSignedUploadUrlMock(...args),
}));

import { POST } from "@/app/api/help/screenshot/route";

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/help/screenshot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
});

describe("POST /api/help/screenshot binds sizeBytes into the signature", () => {
  it("passes sizeBytes through", async () => {
    const res = await POST(req({ contentType: "image/png", sizeBytes: 1_000_000 }));
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBe(1_000_000);
  });

  it("rejects over the 5 MB cap before signing", async () => {
    const res = await POST(req({ contentType: "image/png", sizeBytes: 6 * 1024 * 1024 }));
    expect(res.status).toBe(400);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("still works when sizeBytes is omitted (backward compat)", async () => {
    const res = await POST(req({ contentType: "image/png" }));
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBeUndefined();
  });
});
