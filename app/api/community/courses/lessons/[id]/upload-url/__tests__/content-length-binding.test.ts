/**
 * Task #131 — POST /api/community/courses/lessons/[id]/upload-url never had
 * a server-side size cap. This adds optional `sizeBytes` bound to per-kind
 * caps (500 MB video / 25 MB PDF, both marked UNCONFIRMED in source — need
 * an owner decision) and binds it into the S3 signature when supplied.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireOrgLeaderMock = vi.fn();
const findOwnedLessonMock = vi.fn();
const createSignedUploadUrlMock = vi.fn();

vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: () => requireOrgLeaderMock(),
}));
vi.mock("@/lib/community/courses", () => ({
  findOwnedLesson: (...args: unknown[]) => findOwnedLessonMock(...args),
}));
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...args: unknown[]) => createSignedUploadUrlMock(...args),
}));

import { POST } from "@/app/api/community/courses/lessons/[id]/upload-url/route";

const LESSON_ID = "lesson-1";
function req(body: unknown) {
  return new NextRequest(
    `https://rippleugc.com/api/community/courses/lessons/${LESSON_ID}/upload-url`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
}
const ctx = () => ({ params: Promise.resolve({ id: LESSON_ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgLeaderMock.mockResolvedValue({ orgId: "org-1", error: null });
  findOwnedLessonMock.mockResolvedValue({ id: LESSON_ID });
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
});

describe("POST .../upload-url binds sizeBytes into the signature", () => {
  it("binds sizeBytes for a video within the 500 MB cap", async () => {
    const res = await POST(
      req({ contentType: "video/mp4", sizeBytes: 100_000_000 }),
      ctx(),
    );
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBe(100_000_000);
  });

  it("rejects a video over the 500 MB cap before signing", async () => {
    const res = await POST(
      req({ contentType: "video/mp4", sizeBytes: 501 * 1024 * 1024 }),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("rejects a PDF over the 25 MB cap before signing (video cap would have allowed it)", async () => {
    const res = await POST(
      req({ contentType: "application/pdf", sizeBytes: 26 * 1024 * 1024 }),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("still works when sizeBytes is omitted (backward compat)", async () => {
    const res = await POST(req({ contentType: "video/mp4" }), ctx());
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBeUndefined();
  });
});
