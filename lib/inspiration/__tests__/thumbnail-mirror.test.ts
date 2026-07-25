/**
 * Tests for `mirrorThumbnailToStorage` — the durable thumbnail mirror that
 * keeps inspiration example-video thumbnails renderable after the source IG/
 * TikTok signed CDN URL expires (Bug A).
 *
 * Contract:
 *   - null input          → { url: null, durable: false, reason: "no-url" }
 *                           (no fetch, no upload).
 *   - 200 image response  → uploads bytes, returns
 *                           { url: <durable public URL>, durable: true }.
 *   - non-OK / non-image / empty / oversized / thrown → returns the ORIGINAL
 *     url with `durable: false` and a DISTINGUISHABLE `reason`
 *     (best-effort: still usable, never throws, never blocks the caller).
 *
 * The `reason` assertions are what make a failed mirror findable instead of
 * silent — every failure path must be individually attributable, because a
 * caller stamps `thumbnailMirroredAt` from `durable` and an ops sweep uses
 * `reason` to tell a dead signature apart from a transient S3 blip.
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
  thumbnailMirrorFields,
  platformPostThumbnailFields,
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
    expect(await mirrorThumbnailToStorage("k", null)).toEqual({
      url: null,
      durable: false,
      reason: "no-url",
    });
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
    expect(out).toEqual({
      url: "https://media.rippleugc.com/inspiration/example-videos/auto-abc-0.jpg",
      durable: true,
    });
    // A durable result carries NO reason — `reason` is present iff it failed.
    expect(out.reason).toBeUndefined();
  });

  it("fetches with a BROWSER-realistic User-Agent, never a bot-identifying one", async () => {
    // REGRESSION GUARD — this is the documented root cause of an entire
    // previous wave of blank tiles: the mirror used to send
    // `Mozilla/5.0 (compatible; RippleUGC/1.0)`, Instagram's
    // scontent.cdninstagram.com 403'd every fetch, the mirror silently fell
    // back to the ephemeral url, and the row rotted within hours. The exact
    // UA string may change; what must never change is that it does not
    // announce itself as our service.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(imageResponse(new Uint8Array([1]), "image/jpeg"));
    vi.stubGlobal("fetch", fetchMock);

    await mirrorThumbnailToStorage("k", "https://scontent.cdninstagram.com/a.jpg");

    const init = fetchMock.mock.calls[0][1] as {
      headers: Record<string, string>;
    };
    const ua = init.headers["User-Agent"];
    expect(ua).toBeTruthy();
    // Must not identify as a bot / our own service.
    expect(ua).not.toMatch(/RippleUGC|compatible;|bot|crawler|spider/i);
    // Must be the same iPhone Safari family the proven heal cores use
    // (lib/inspiration/heal-thumbnail.ts, lib/platform-posts/thumbnail-heal.ts).
    expect(ua).toMatch(/^Mozilla\/5\.0 \(iPhone;/);
    expect(ua).toContain("AppleWebKit");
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

  it("reports durable:false + upstream-not-ok on a non-OK response, without throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, headers: { get: () => null } } as unknown as Response),
    );
    const original = "https://scontent.cdninstagram.com/expired.jpg";
    const result = await mirrorThumbnailToStorage("k", original);
    // Still USABLE (caller can persist it) but explicitly NOT durable,
    // with a reason that distinguishes this failure from the others.
    expect(result).toEqual({
      url: original,
      durable: false,
      reason: "upstream-not-ok",
    });
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("reports durable:false + non-image-content-type for a non-image body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(imageResponse(new Uint8Array([1, 2]), "text/html")),
    );
    const original = "https://scontent.cdninstagram.com/notimage";
    const result = await mirrorThumbnailToStorage("k", original);
    // Still USABLE (caller can persist it) but explicitly NOT durable,
    // with a reason that distinguishes this failure from the others.
    expect(result).toEqual({
      url: original,
      durable: false,
      reason: "non-image-content-type",
    });
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("reports durable:false + invalid-size for an empty body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(imageResponse(new Uint8Array([]), "image/jpeg")),
    );
    const original = "https://x.tiktokcdn.com/empty.jpg";
    const result = await mirrorThumbnailToStorage("k", original);
    // Still USABLE (caller can persist it) but explicitly NOT durable,
    // with a reason that distinguishes this failure from the others.
    expect(result).toEqual({
      url: original,
      durable: false,
      reason: "invalid-size",
    });
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("reports durable:false + invalid-size for an OVERSIZED body", async () => {
    // > MAX_THUMBNAIL_BYTES (5 MiB). Shares the `invalid-size` reason with the
    // empty-body case: both mean "the bytes were unusable", as opposed to the
    // upstream/transport failures above.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          imageResponse(new Uint8Array(5 * 1024 * 1024 + 1), "image/jpeg"),
        ),
    );
    const original = "https://x.tiktokcdn.com/huge.jpg";
    expect(await mirrorThumbnailToStorage("k", original)).toEqual({
      url: original,
      durable: false,
      reason: "invalid-size",
    });
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("reports durable:false + mirror-error when fetch throws (best-effort)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const original = "https://x.tiktokcdn.com/boom.jpg";
    const result = await mirrorThumbnailToStorage("k", original);
    // Still USABLE (caller can persist it) but explicitly NOT durable,
    // with a reason that distinguishes this failure from the others.
    expect(result).toEqual({
      url: original,
      durable: false,
      reason: "mirror-error",
    });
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
    expect(out[0]).toEqual({
      url: "https://media.rippleugc.com/inspiration/example-videos/a.jpg",
      durable: true,
    });
    expect(out[1]).toEqual({ url: null, durable: false, reason: "no-url" });
    // Already-durable: passed through as durable, with NO re-download.
    expect(out[2]).toEqual({ url: durable, durable: true });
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
    expect(out).toEqual([
      { url: original, durable: false, reason: "mirror-error" },
    ]);
  });

  it("an ALREADY-durable row short-circuits with ZERO network calls", async () => {
    // The idempotency guard is what makes a re-run free. If it regresses,
    // every sync re-downloads and re-uploads every thumbnail it already owns.
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/x.jpg";
    const s3 = "https://ripple-videos.s3.us-east-1.amazonaws.com/y.jpg";
    const out = await mirrorThumbnails([
      { key: "a", url: durable },
      { key: "b", url: s3 },
    ]);

    expect(out).toEqual([
      { url: durable, durable: true },
      { url: s3, durable: true },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadBufferMock).not.toHaveBeenCalled();
  });

  it("a mid-batch failure does NOT abort the batch — every other item still mirrors", async () => {
    // The surrounding job (a 50-video creator sync) must complete normally
    // when one thumbnail fails. Item 1 rejects; items 0 and 2 must still come
    // back durable, and the whole call must resolve rather than reject.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("boom")) throw new Error("CDN exploded");
        return imageResponse(new Uint8Array([1, 2, 3]), "image/jpeg");
      }),
    );

    const out = await mirrorThumbnails([
      { key: "a", url: "https://scontent.cdninstagram.com/ok1.jpg" },
      { key: "b", url: "https://scontent.cdninstagram.com/boom.jpg" },
      { key: "c", url: "https://scontent.cdninstagram.com/ok2.jpg" },
    ]);

    expect(out[0]).toEqual({
      url: "https://media.rippleugc.com/inspiration/example-videos/a.jpg",
      durable: true,
    });
    expect(out[1]).toEqual({
      url: "https://scontent.cdninstagram.com/boom.jpg",
      durable: false,
      reason: "mirror-error",
    });
    expect(out[2]).toEqual({
      url: "https://media.rippleugc.com/inspiration/example-videos/c.jpg",
      durable: true,
    });
    expect(uploadBufferMock).toHaveBeenCalledTimes(2);
  });
});

describe("thumbnailMirrorFields / platformPostThumbnailFields", () => {
  it("stamps thumbnailMirroredAt ONLY for a durable result", () => {
    const durable = thumbnailMirrorFields({ url: "https://cdn/x", durable: true });
    expect(durable.thumbnailUrl).toBe("https://cdn/x");
    expect(durable.thumbnailMirroredAt).toBeInstanceOf(Date);

    // A failed mirror must persist the fallback url with a NULL stamp — that
    // null is the entire findability mechanism for a never-mirrored row.
    const failed = thumbnailMirrorFields({
      url: "https://scontent.cdninstagram.com/expiring.jpg",
      durable: false,
      reason: "upstream-not-ok",
    });
    expect(failed).toEqual({
      thumbnailUrl: "https://scontent.cdninstagram.com/expiring.jpg",
      thumbnailMirroredAt: null,
    });
  });

  it("writes PlatformPost's thumbnail to mediaUrl, not thumbnailUrl", () => {
    // PlatformPost stores its thumbnail on `mediaUrl` (see
    // lib/inspiration/heal-thumbnail.ts) — a wrong field name here would
    // silently write nothing renderable.
    expect(
      platformPostThumbnailFields({ url: "https://cdn/x", durable: true }),
    ).toMatchObject({ mediaUrl: "https://cdn/x" });
    expect(
      platformPostThumbnailFields({
        url: "https://cdn/x",
        durable: false,
        reason: "mirror-error",
      }),
    ).toEqual({ mediaUrl: "https://cdn/x", thumbnailMirroredAt: null });
  });
});
