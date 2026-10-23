/**
 * The `cover_url` cell's only consumer.
 *
 * ⛔ NOTHING SIGNED EVER REACHES THE SHEET. What is asserted here is the other
 * half of that promise: a token alone is not access — every branch that DOES
 * serve bytes mints a short-lived signed URL at CLICK time and redirects.
 *
 * The three cover forms are the three branches: an uploaded image is already
 * the bytes we publish, a picked frame (with or without a crop) has to become
 * a JPEG in the housekeeping worker first, and NO cover is an honest 404
 * rather than a broken image.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn() },
  video: { findUnique: vi.fn() },
}));
const storage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(),
  objectExists: vi.fn(),
}));
const queue = vi.hoisted(() => ({ enqueueCoverStill: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/storage", () => storage);
vi.mock("@/lib/queue", () => queue);

import { GET } from "../route";
import { signHandoffCoverToken } from "@/lib/sheets/handoff-cover-link";
import { signHandoffVideoToken } from "@/lib/sheets/handoff-video-link";
import { renderedCoverStoragePath } from "@/lib/posts/cover-render";
import { NO_CROP } from "@/lib/posts/cover-crop";

const VIDEO = {
  id: "video-1",
  userId: "user-1",
  storagePath: "user-1/cut.mp4",
  coverImagePath: null as string | null,
  coverFrameMs: null as number | null,
  coverCrop: null as unknown,
};

function call(token: string) {
  return GET({} as never, { params: Promise.resolve({ token }) });
}

const TOKEN = () => signHandoffCoverToken({ postId: "post-1", videoId: "video-1" });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = "test-secret";
  db.scheduledPost.findUnique.mockResolvedValue({ videoId: "video-1" });
  storage.createSignedDownloadUrl.mockResolvedValue("https://s3.example/signed?X-Amz-Signature=abc");
  storage.objectExists.mockResolvedValue(true);
});

describe("GET /api/posts/handoff-cover/[token]", () => {
  it("refuses a forged, malformed or foreign token", async () => {
    for (const bad of ["", "nonsense", "a.b", signHandoffVideoToken({ postId: "post-1", videoId: "video-1" })]) {
      expect((await call(bad)).status).toBe(404);
    }
    expect(db.video.findUnique).not.toHaveBeenCalled();
  });

  it("refuses once the post's video has been swapped out from under the link", async () => {
    db.scheduledPost.findUnique.mockResolvedValue({ videoId: "video-2" });
    expect((await call(TOKEN())).status).toBe(404);
  });

  it("form 1 — an UPLOADED cover image is signed and served directly, no render", async () => {
    db.video.findUnique.mockResolvedValue({
      ...VIDEO,
      coverImagePath: "covers/user-1/video-1.jpg",
    });
    const res = await call(TOKEN());
    expect(res.status).toBe(302);
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledWith(
      "covers/user-1/video-1.jpg",
      300,
    );
    expect(queue.enqueueCoverStill).not.toHaveBeenCalled();
  });

  it("form 2 — a PICKED FRAME with no crop serves the rendered still at the no-crop key", async () => {
    db.video.findUnique.mockResolvedValue({ ...VIDEO, coverFrameMs: 3420 });
    const res = await call(TOKEN());
    expect(res.status).toBe(302);
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledWith(
      renderedCoverStoragePath("user-1", "video-1", 3420, NO_CROP),
      300,
    );
  });

  it("form 3 — a FRAME + CROP serves a DIFFERENT key, so a re-crop can never serve stale pixels", async () => {
    const crop = { z: 1.8, x: 0.31, y: 0.62 };
    db.video.findUnique.mockResolvedValue({
      ...VIDEO,
      coverFrameMs: 3420,
      coverCrop: crop,
    });
    await call(TOKEN());
    const key = storage.createSignedDownloadUrl.mock.calls[0][0];
    expect(key).toBe(renderedCoverStoragePath("user-1", "video-1", 3420, crop));
    expect(key).not.toBe(
      renderedCoverStoragePath("user-1", "video-1", 3420, NO_CROP),
    );
  });

  it("enqueues the render on a COLD click and serves it once it lands", async () => {
    db.video.findUnique.mockResolvedValue({ ...VIDEO, coverFrameMs: 3420 });
    storage.objectExists.mockResolvedValueOnce(false).mockResolvedValue(true);

    const res = await call(TOKEN());
    expect(queue.enqueueCoverStill).toHaveBeenCalledWith("video-1", "3420-1000-500-500");
    expect(res.status).toBe(302);
  });

  it("NO cover is a 404 that says the platform picks its own frame — never a broken image", async () => {
    db.video.findUnique.mockResolvedValue(VIDEO);
    const res = await call(TOKEN());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "This post has no cover — the platform picks its own frame.",
    });
    expect(queue.enqueueCoverStill).not.toHaveBeenCalled();
  });
});
