/**
 * GET /api/posts/handoff-video/[token] — the redirect route staff click from
 * the handoff sheet's `video_url` cell.
 *
 * Never returns a raw signed S3 URL to a caller with an invalid/stale token,
 * and never redirects to a file that is no longer the post's CURRENT video —
 * a detached/replaced video must not keep serving under an old link.
 *
 * ⬅️ THE LIVENESS CHECK WIDENED (QA ts-06). Detaching the video used to be the
 * ONLY thing that could retire the link, so a cancelled post or a retracted
 * handoff kept minting fresh presigned URLs for the rest of the token's 180
 * days. The post's `status` and `publishHandoff` are now read on every click,
 * so the fixtures below carry a LIVE handoff rather than `{ videoId }` alone.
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
/** A post whose handoff is still live — the only state that may serve. */
function LIVE(over: Record<string, unknown>) {
  return { status: "SCHEDULED", publishHandoff: "SHEET_WRITTEN", ...over };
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
    db.scheduledPost.findUnique.mockResolvedValue(LIVE({ videoId: "video-NEW" }));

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
    db.scheduledPost.findUnique.mockResolvedValue(LIVE({ videoId: "video-1" }));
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

  // ─── The link is a REVOCABLE POINTER, not a 180-day credential ────────────
  // The URL lives in an external staff sheet cell we cannot edit, so refusing
  // HERE is the only revocation there is.

  it.each(["CANCELLED", "REJECTED"])(
    "404s once the post is %s, and never signs anything",
    async (status) => {
      const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
      db.scheduledPost.findUnique.mockResolvedValue(LIVE({ videoId: "video-1", status }));

      const res = await GET(req(token), ctx(token));

      expect(res.status).toBe(404);
      expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
    },
  );

  it("404s a status this route has never heard of (allow-list, fail closed)", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    db.scheduledPost.findUnique.mockResolvedValue(
      LIVE({ videoId: "video-1", status: "SOME_FUTURE_STATE" }),
    );

    expect((await GET(req(token), ctx(token))).status).toBe(404);
  });

  it("404s once the handoff has been RETRACTED (publishHandoff back to null)", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    db.scheduledPost.findUnique.mockResolvedValue(
      LIVE({ videoId: "video-1", publishHandoff: null }),
    );

    const res = await GET(req(token), ctx(token));

    expect(res.status).toBe(404);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("still serves the TERMINAL SHEET_PUBLISHED handoff — staff already posted it", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    db.scheduledPost.findUnique.mockResolvedValue(
      LIVE({ videoId: "video-1", status: "PUBLISHED", publishHandoff: "SHEET_PUBLISHED" }),
    );
    db.video.findUnique.mockResolvedValue({ storagePath: "u1/cut.mp4" });

    expect((await GET(req(token), ctx(token))).status).toBe(302);
  });

  it("asks the database for the liveness columns, not just videoId", async () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    db.scheduledPost.findUnique.mockResolvedValue(LIVE({ videoId: "video-1" }));
    db.video.findUnique.mockResolvedValue({ storagePath: "u1/cut.mp4" });

    await GET(req(token), ctx(token));

    const select = db.scheduledPost.findUnique.mock.calls[0][0].select;
    expect(select).toMatchObject({ status: true, publishHandoff: true });
  });
});
