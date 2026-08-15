/**
 * GET /api/posts/handoff-video/[token] — the redirect route staff click from
 * the handoff sheet's `video_url` cell.
 *
 * Never returns a raw signed S3 URL to a caller with an invalid/stale token,
 * and never redirects to a file that is no longer the post's CURRENT video —
 * a detached/replaced video must not keep serving under an old link.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn() },
  video: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const mockCreateSignedDownloadUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => mockCreateSignedDownloadUrl(...a),
}));

import { GET } from "@/app/api/posts/handoff-video/[token]/route";
import { signHandoffVideoToken } from "@/lib/sheets/handoff-video-link";

const ORIGINAL_ENV = { ...process.env };

function req(token: string) {
  return new Request(`http://localhost/api/posts/handoff-video/${token}`) as never;
}
function ctx(token: string) {
  return { params: Promise.resolve({ token }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = "test-secret";
  mockCreateSignedDownloadUrl.mockResolvedValue(
    "https://s3.example.com/bucket/u1/cut.mp4?X-Amz-Signature=abc",
  );
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("GET /api/posts/handoff-video/[token]", () => {
  it("404s an invalid/forged token without touching the database", async () => {
    const res = await GET(req("garbage"), ctx("garbage"));
    expect(res.status).toBe(404);
    expect(db.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("404s an EXPIRED token", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" }, -1);
    const res = await GET(req(token), ctx(token));
    expect(res.status).toBe(404);
  });

  it("404s when the post's video has since been DETACHED or REPLACED", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-OLD" });
    db.scheduledPost.findUnique.mockResolvedValue({ videoId: "video-NEW" });

    const res = await GET(req(token), ctx(token));

    expect(res.status).toBe(404);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("404s when the post no longer exists", async () => {
    const token = signHandoffVideoToken({ postId: "post-gone", videoId: "video-1" });
    db.scheduledPost.findUnique.mockResolvedValue(null);

    const res = await GET(req(token), ctx(token));

    expect(res.status).toBe(404);
  });

  it("redirects to a FRESH short-lived signed URL for the current video", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    db.scheduledPost.findUnique.mockResolvedValue({ videoId: "video-1" });
    db.video.findUnique.mockResolvedValue({ storagePath: "u1/cut.mp4" });

    const res = await GET(req(token), ctx(token));

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("s3.example.com");
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "u1/cut.mp4",
      expect.any(Number),
    );
    // Short-lived — this response is fetched immediately by the browser
    // following the redirect, never stored anywhere.
    const ttl = mockCreateSignedDownloadUrl.mock.calls[0][1] as number;
    expect(ttl).toBeLessThanOrEqual(15 * 60);
  });
});
