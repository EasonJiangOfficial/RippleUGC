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

import {
  mirrorThumbnailToStorage,
  mirrorThumbnails,
  isDurableThumbnailUrl,
} from "@/lib/inspiration/thumbnail-mirror";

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

describe("isDurableThumbnailUrl", () => {
  it.each([
    "https://media.rippleugc.com/inspiration/example-videos/x.jpg",
    "https://ripple-videos.s3.us-east-1.amazonaws.com/x.jpg",
    "https://s3.us-east-1.amazonaws.com/bucket/x.jpg",
  ])("treats durable storage URLs as durable: %s", (url) => {
    expect(isDurableThumbnailUrl(url)).toBe(true);
  });

  it.each([
    "https://scontent.cdninstagram.com/signed.jpg?token=x",
    "https://p16.tiktokcdn-us.com/c.jpg",
    "not-a-url",
    "",
  ])("treats ephemeral / unparseable / empty as NOT durable: %s", (url) => {
    expect(isDurableThumbnailUrl(url)).toBe(false);
  });

  it("returns false for null / undefined", () => {
    expect(isDurableThumbnailUrl(null)).toBe(false);
    expect(isDurableThumbnailUrl(undefined)).toBe(false);
  });

  it("does not treat a look-alike spoof host as durable", () => {
    expect(
      isDurableThumbnailUrl("https://media.rippleugc.com.evil.io/x.jpg"),
    ).toBe(false);
    expect(isDurableThumbnailUrl("https://amazonaws.com.evil.io/x.jpg")).toBe(
      false,
    );
  });
});

describe("mirrorThumbnails (bounded batch)", () => {
  it("mirrors only ephemeral urls, skips null + already-durable without fetching", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(imageResponse(new Uint8Array([1, 2, 3]), "image/jpeg"));
    vi.stubGlobal("fetch", fetchMock);

    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/old.jpg";
    const out = await mirrorThumbnails([
      { key: "a", url: "https://scontent.cdninstagram.com/sign.jpg" },
      { key: "b", url: null },
      { key: "c", url: durable },
    ]);

    // Positionally aligned output.
    expect(out).toHaveLength(3);
    expect(out[0]).toBe("https://media.rippleugc.com/inspiration/example-videos/a.jpg");
    expect(out[1]).toBeNull();
    expect(out[2]).toBe(durable);
    // Only the single ephemeral url triggered a download.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(uploadBufferMock).toHaveBeenCalledTimes(1);
  });

  it("never exceeds the concurrency limit of in-flight downloads", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return imageResponse(new Uint8Array([1]), "image/jpeg");
      }),
    );

    const items = Array.from({ length: 12 }, (_, i) => ({
      key: `k${i}`,
      url: `https://scontent.cdninstagram.com/${i}.jpg`,
    }));
    const out = await mirrorThumbnails(items, 3);

    expect(out).toHaveLength(12);
    expect(maxInFlight).toBeLessThanOrEqual(3);
  });

  it("never throws — a failing mirror falls back to the original url", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    const original = "https://x.tiktokcdn.com/a.jpg";
    const out = await mirrorThumbnails([{ key: "a", url: original }]);
    expect(out).toEqual([original]);
  });
});
