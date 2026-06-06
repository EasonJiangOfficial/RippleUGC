/**
 * mirrorThumbnailBytes — uploads ALREADY-FETCHED thumbnail bytes to durable
 * storage (used by the /api/thumbnail proxy's self-heal path so the image isn't
 * downloaded twice). Mocks @/lib/storage.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { uploadBufferMock, getPublicUrlMock } = vi.hoisted(() => ({
  uploadBufferMock: vi.fn(),
  getPublicUrlMock: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: uploadBufferMock,
  getPublicUrl: getPublicUrlMock,
}));

import {
  mirrorThumbnailBytes,
  isDurableThumbnailUrl,
} from "@/lib/inspiration/thumbnail-mirror";

beforeEach(() => {
  vi.clearAllMocks();
  uploadBufferMock.mockResolvedValue(undefined);
  getPublicUrlMock.mockImplementation(
    (p: string) => `https://media.rippleugc.com/${p}`,
  );
});

describe("mirrorThumbnailBytes", () => {
  it("uploads jpg bytes to the example-videos key and returns the durable URL", async () => {
    const url = await mirrorThumbnailBytes("vid_1", Buffer.from([1, 2, 3]), "image/jpeg");
    expect(uploadBufferMock).toHaveBeenCalledOnce();
    const [path, buf, ct] = uploadBufferMock.mock.calls[0];
    expect(path).toBe("inspiration/example-videos/vid_1.jpg");
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(ct).toBe("image/jpeg");
    expect(url).toBe("https://media.rippleugc.com/inspiration/example-videos/vid_1.jpg");
    expect(isDurableThumbnailUrl(url)).toBe(true); // the result is durable
  });

  it("uses a .png extension for image/png", async () => {
    await mirrorThumbnailBytes("vid_2", Buffer.from([9]), "image/png");
    expect(uploadBufferMock.mock.calls[0][0]).toBe("inspiration/example-videos/vid_2.png");
  });

  it("returns null without uploading for a non-image content type", async () => {
    const url = await mirrorThumbnailBytes("vid_3", Buffer.from([1]), "text/html");
    expect(url).toBeNull();
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("returns null without uploading for empty or oversized buffers", async () => {
    expect(await mirrorThumbnailBytes("v", Buffer.alloc(0), "image/jpeg")).toBeNull();
    expect(await mirrorThumbnailBytes("v", Buffer.alloc(6 * 1024 * 1024), "image/jpeg")).toBeNull();
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("returns null (never throws) when storage upload fails", async () => {
    uploadBufferMock.mockRejectedValueOnce(new Error("s3 down"));
    const url = await mirrorThumbnailBytes("vid_4", Buffer.from([1, 2]), "image/jpeg");
    expect(url).toBeNull();
  });
});

describe("isDurableThumbnailUrl", () => {
  it("treats media CDN + S3 as durable, ephemeral CDNs + null as not", () => {
    expect(isDurableThumbnailUrl("https://media.rippleugc.com/x.jpg")).toBe(true);
    expect(isDurableThumbnailUrl("https://bucket.s3.us-east-1.amazonaws.com/x.jpg")).toBe(true);
    expect(isDurableThumbnailUrl("https://scontent.cdninstagram.com/x.jpg?token=abc")).toBe(false);
    expect(isDurableThumbnailUrl(null)).toBe(false);
    expect(isDurableThumbnailUrl(undefined)).toBe(false);
  });
});
