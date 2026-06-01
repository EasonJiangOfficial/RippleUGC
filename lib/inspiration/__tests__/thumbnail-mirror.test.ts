/**
 * Tests for `mirrorThumbnailToStorage` — the durable thumbnail mirror that
 * keeps inspiration example-video thumbnails renderable after the source IG/
 * TikTok signed CDN URL expires (Bug A).
 *
 * Contract:
 *   - null input            → null (no fetch, no upload).
 *   - 200 image response     → uploads bytes, returns the durable public URL.
 *   - non-OK / non-image / empty / oversized / thrown → returns the ORIGINAL
 *     url unchanged (best-effort, never blocks the caller).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { uploadBufferMock, getPublicUrlMock } = vi.hoisted(() => ({
  uploadBufferMock: vi.fn(),
  getPublicUrlMock: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: uploadBufferMock,
  getPublicUrl: getPublicUrlMock,
}));

import { mirrorThumbnailToStorage } from "@/lib/inspiration/thumbnail-mirror";

function imageResponse(bytes: Uint8Array, contentType = "image/jpeg"): Response {
  return {
    ok: true,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? contentType : null) },
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  uploadBufferMock.mockResolvedValue(undefined);
  getPublicUrlMock.mockImplementation(
    (p: string) => `https://media.rippleugc.com/${p}`,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mirrorThumbnailToStorage", () => {
  it("returns null for a null url without touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await mirrorThumbnailToStorage("k", null)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("mirrors a 200 image and returns the durable public URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(imageResponse(new Uint8Array([1, 2, 3]), "image/jpeg")),
    );
    const out = await mirrorThumbnailToStorage(
      "auto-abc-0",
      "https://scontent.cdninstagram.com/signed.jpg?token=expiring",
    );
    expect(uploadBufferMock).toHaveBeenCalledOnce();
    const [path, buffer, ct] = uploadBufferMock.mock.calls[0];
    expect(path).toBe("inspiration/example-videos/auto-abc-0.jpg");
    expect(buffer).toBeInstanceOf(Buffer);
    expect(ct).toBe("image/jpeg");
    expect(out).toBe("https://media.rippleugc.com/inspiration/example-videos/auto-abc-0.jpg");
  });

  it("uses a .png extension for png thumbnails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(imageResponse(new Uint8Array([1]), "image/png")),
    );
    await mirrorThumbnailToStorage("k", "https://x.tiktokcdn.com/c.png");
    expect(uploadBufferMock.mock.calls[0][0]).toBe(
      "inspiration/example-videos/k.png",
    );
  });

  it("returns the original url unchanged on a non-OK response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, headers: { get: () => null } } as unknown as Response),
    );
    const original = "https://scontent.cdninstagram.com/expired.jpg";
    expect(await mirrorThumbnailToStorage("k", original)).toBe(original);
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("returns the original url when the response is not an image", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(imageResponse(new Uint8Array([1, 2]), "text/html")),
    );
    const original = "https://scontent.cdninstagram.com/notimage";
    expect(await mirrorThumbnailToStorage("k", original)).toBe(original);
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("returns the original url for an empty body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(imageResponse(new Uint8Array([]), "image/jpeg")),
    );
    const original = "https://x.tiktokcdn.com/empty.jpg";
    expect(await mirrorThumbnailToStorage("k", original)).toBe(original);
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("returns the original url when fetch throws (best-effort)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const original = "https://x.tiktokcdn.com/boom.jpg";
    expect(await mirrorThumbnailToStorage("k", original)).toBe(original);
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });
});
