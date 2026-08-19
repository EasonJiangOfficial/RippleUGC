/**
 * Task #131 — POST /api/community/courses/lessons/[id]/upload-url never had
 * a server-side size cap. This adds optional `sizeBytes` bound to per-kind
 * caps and binds it into the S3 signature when supplied.
 *
 * The caps now live in `lib/community/lesson-upload-limits` and are SHARED with
 * the multipart routes, so this file asserts against those constants rather
 * than against literals — the point of the shared module is that a cap cannot
 * change on one upload path and not the other.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  MAX_LESSON_PDF_BYTES,
  MAX_LESSON_VIDEO_BYTES,
} from "@/lib/community/lesson-upload-limits";

const requireOrgLeaderMock = vi.fn();
const findOwnedLessonMock = vi.fn();
const createSignedUploadUrlMock = vi.fn();

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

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
  findOwnedLessonMock.mockResolvedValue({
    id: LESSON_ID,
    module: { course: { kind: "COURSE" } },
  });
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
});

describe("POST .../upload-url binds sizeBytes into the signature", () => {
  it("binds sizeBytes for a video within the cap", async () => {
    const res = await POST(
      req({ contentType: "video/mp4", sizeBytes: 100_000_000 }),
      ctx(),
    );
    expect(res.status).toBe(200);
    const [, , contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentLength).toBe(100_000_000);
  });

  it("no longer rejects a video at the old 500 MB limit", async () => {
    // The cap moved to MAX_LESSON_VIDEO_BYTES so lessons can carry real course
    // recordings. Sizes past this route's practical range go to multipart, but
    // the CAP is a property of the lesson, not of the transport, so it is the
    // same number on both paths.
    const res = await POST(
      req({ contentType: "video/mp4", sizeBytes: 501 * 1024 * 1024 }),
      ctx(),
    );
    expect(res.status).toBe(200);
  });

  it("rejects a video over the shared video cap before signing", async () => {
    const res = await POST(
      req({ contentType: "video/mp4", sizeBytes: MAX_LESSON_VIDEO_BYTES + 1 }),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("rejects a PDF over the 25 MB cap before signing (video cap would have allowed it)", async () => {
    expect(MAX_LESSON_PDF_BYTES).toBe(25 * 1024 * 1024);
    const res = await POST(
      req({ contentType: "application/pdf", sizeBytes: MAX_LESSON_PDF_BYTES + 1 }),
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
