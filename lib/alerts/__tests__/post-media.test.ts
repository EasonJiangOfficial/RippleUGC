/**
 * resolveAlertPostMedia — video vs thumbnail vs none, org-scoped + best-effort.
 *
 * Mocks the three collaborators (prisma / storage.downloadFile / the thumbnail
 * heal) so the pure decision logic is exercised end-to-end:
 *   - picks the SOURCE VIDEO when a Supabase/S3 source exists AND is under cap;
 *   - falls back to the THUMBNAIL when there is no source video, an oversized
 *     one, or a download failure;
 *   - falls back to NONE when neither video nor thumbnail is available;
 *   - a foreign / unknown post id resolves to NONE (org-scoped, no leak);
 *   - never throws, and NEVER selects a pay/earnings column (money-free).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory mocks ──────────────────────────────────────────────────────────
const findFirst = vi.fn();
const downloadFile = vi.fn();
const resolvePublicThumbnailUrl = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: { platformPost: { findFirst: (...a: unknown[]) => findFirst(...a) } },
}));
vi.mock("@/lib/storage", () => ({
  downloadFile: (...a: unknown[]) => downloadFile(...a),
}));
vi.mock("@/lib/platform-posts/thumbnail-heal", () => ({
  resolvePublicThumbnailUrl: (...a: unknown[]) => resolvePublicThumbnailUrl(...a),
}));

import {
  resolveAlertPostMedia,
  extractAlertPostId,
  MAX_DISCORD_UPLOAD_BYTES,
} from "../post-media";

/** A blob whose arrayBuffer() yields `size` bytes. */
function blobOfSize(size: number): { arrayBuffer: () => Promise<ArrayBuffer> } {
  return { arrayBuffer: async () => new Uint8Array(size).buffer };
}

/** A post row with a source video of the given stored size. */
function postWithVideo(sizeBytes: number, over?: Partial<Record<string, unknown>>) {
  return {
    id: "post-1",
    platform: "TIKTOK",
    platformPostId: "tt-123",
    mediaUrl: "https://cdn.example.com/thumb.jpg",
    permalinkUrl: null,
    scheduledPostTarget: {
      scheduledPost: {
        video: {
          storagePath: "videos/u1/clip.mp4",
          sizeBytes: BigInt(sizeBytes),
          mimeType: "video/mp4",
        },
      },
    },
    connectedAccount: { username: "creator", provider: "PFM", accessToken: "enc" },
    ...over,
  };
}

/** A scraped post row (no source video). */
function scrapedPost(over?: Partial<Record<string, unknown>>) {
  return {
    id: "post-2",
    platform: "INSTAGRAM",
    platformPostId: "ig-999",
    mediaUrl: "https://cdn.example.com/ig.jpg",
    permalinkUrl: "https://instagram.com/p/abc",
    scheduledPostTarget: null,
    connectedAccount: { username: "insta", provider: "META_DIRECT", accessToken: "enc" },
    ...over,
  };
}

beforeEach(() => {
  findFirst.mockReset();
  downloadFile.mockReset();
  resolvePublicThumbnailUrl.mockReset();
});

describe("extractAlertPostId", () => {
  it("reads context.postId (BREAKOUT_POST) and rejects everything else", () => {
    expect(extractAlertPostId({ postId: "post-1", postViews: 100 })).toBe("post-1");
    expect(extractAlertPostId({ postViews: 100 })).toBeNull();
    expect(extractAlertPostId({ postId: "" })).toBeNull();
    expect(extractAlertPostId({ postId: 42 })).toBeNull();
    expect(extractAlertPostId(null)).toBeNull();
    expect(extractAlertPostId("nope")).toBeNull();
    expect(extractAlertPostId([{ postId: "x" }])).toBeNull();
  });
});

describe("resolveAlertPostMedia", () => {
  it("picks the source video when it exists and is under the cap", async () => {
    findFirst.mockResolvedValueOnce(postWithVideo(2 * 1024 * 1024));
    downloadFile.mockResolvedValueOnce(blobOfSize(2 * 1024 * 1024));

    const media = await resolveAlertPostMedia("post-1", "org-1");
    expect(media.kind).toBe("video");
    if (media.kind === "video") {
      expect(media.filename).toBe("post-preview.mp4");
      expect(media.contentType).toBe("video/mp4");
      expect(media.bytes.byteLength).toBe(2 * 1024 * 1024);
    }
    expect(resolvePublicThumbnailUrl).not.toHaveBeenCalled();
    // ORG-SCOPED: the lookup pins the post to a member of this org.
    const where = (findFirst.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(JSON.stringify(where)).toContain("org-1");
  });

  it("falls back to the thumbnail when the stored source size exceeds the cap", async () => {
    findFirst.mockResolvedValueOnce(postWithVideo(MAX_DISCORD_UPLOAD_BYTES + 1));
    resolvePublicThumbnailUrl.mockResolvedValueOnce("https://cdn.example.com/thumb.jpg");

    const media = await resolveAlertPostMedia("post-1", "org-1");
    expect(media.kind).toBe("thumbnail");
    if (media.kind === "thumbnail") {
      expect(media.imageUrl).toBe("https://cdn.example.com/thumb.jpg");
    }
    // Never downloaded the oversized object.
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it("falls back to the thumbnail when a downloaded video exceeds the cap", async () => {
    // Declared size lies (small) but the real bytes are over the cap.
    findFirst.mockResolvedValueOnce(postWithVideo(1024));
    downloadFile.mockResolvedValueOnce(blobOfSize(MAX_DISCORD_UPLOAD_BYTES + 10));
    resolvePublicThumbnailUrl.mockResolvedValueOnce("https://cdn.example.com/thumb.jpg");

    const media = await resolveAlertPostMedia("post-1", "org-1");
    expect(media.kind).toBe("thumbnail");
  });

  it("falls back to the thumbnail on a download failure (never throws)", async () => {
    findFirst.mockResolvedValueOnce(postWithVideo(1024));
    downloadFile.mockRejectedValueOnce(new Error("S3 down"));
    resolvePublicThumbnailUrl.mockResolvedValueOnce("https://cdn.example.com/thumb.jpg");

    const media = await resolveAlertPostMedia("post-1", "org-1");
    expect(media.kind).toBe("thumbnail");
  });

  it("uses the thumbnail for a scraped post with no source video", async () => {
    findFirst.mockResolvedValueOnce(scrapedPost());
    resolvePublicThumbnailUrl.mockResolvedValueOnce("https://cdn.example.com/ig.jpg");

    const media = await resolveAlertPostMedia("post-2", "org-1");
    expect(media.kind).toBe("thumbnail");
    if (media.kind === "thumbnail") {
      expect(media.imageUrl).toBe("https://cdn.example.com/ig.jpg");
    }
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it("returns none when neither video nor thumbnail is available", async () => {
    findFirst.mockResolvedValueOnce(scrapedPost());
    resolvePublicThumbnailUrl.mockResolvedValueOnce(null);

    const media = await resolveAlertPostMedia("post-2", "org-1");
    expect(media.kind).toBe("none");
  });

  it("returns none for an unknown / foreign post id (org-scoped, no leak)", async () => {
    findFirst.mockResolvedValueOnce(null);

    const media = await resolveAlertPostMedia("post-x", "org-1");
    expect(media.kind).toBe("none");
    expect(downloadFile).not.toHaveBeenCalled();
    expect(resolvePublicThumbnailUrl).not.toHaveBeenCalled();
  });

  it("returns none (never throws) when the DB lookup itself fails", async () => {
    findFirst.mockRejectedValueOnce(new Error("db down"));
    const media = await resolveAlertPostMedia("post-1", "org-1");
    expect(media.kind).toBe("none");
  });

  it("returns none for an empty post id without a DB call", async () => {
    const media = await resolveAlertPostMedia("", "org-1");
    expect(media.kind).toBe("none");
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("is MONEY-FREE: the select carries no pay/earnings columns", async () => {
    findFirst.mockResolvedValueOnce(scrapedPost());
    resolvePublicThumbnailUrl.mockResolvedValueOnce(null);
    await resolveAlertPostMedia("post-2", "org-1");

    const select = JSON.stringify(
      (findFirst.mock.calls[0][0] as { select: unknown }).select,
    ).toLowerCase();
    for (const banned of [
      "payment",
      "earnings",
      "pay",
      "cpm",
      "bonus",
      "manualearnings",
    ]) {
      expect(select).not.toContain(banned);
    }
  });
});
