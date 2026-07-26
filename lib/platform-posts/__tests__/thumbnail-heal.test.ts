/**
 * Tests for lib/platform-posts/thumbnail-heal — the PlatformPost thumbnail
 * SELF-HEAL-ON-VIEW core (B4):
 *  - stored-URL fast path serves bytes with no upstream recovery call;
 *  - expired → platform refresh → PERSISTED to the row → bytes served:
 *      TikTok via free oEmbed (canonical URL from permalink / construction),
 *      Instagram via the account Graph token (direct) or app-token oEmbed
 *      (permalink), YouTube via the deterministic i.ytimg.com URL;
 *  - CONCURRENT heals for one post share ONE upstream refresh (dedupe);
 *  - failures are negative-cached for a few minutes (no oEmbed hammering)
 *    and expire after the TTL;
 *  - total failure → 404 so the client <img> can swap to the placeholder
 *    exactly once (no pixel masquerading as success, no retry loop).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { get: axiosGet } }));

const postUpdate = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/prisma", () => ({
  prisma: { platformPost: { update: postUpdate } },
}));

const { mirrorBytesMock } = vi.hoisted(() => ({ mirrorBytesMock: vi.fn() }));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Stub ONLY the S3-touching calls; keep the pure helpers real.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnailBytes: mirrorBytesMock };
});

const decryptMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/encrypt", () => ({
  decrypt: (...args: unknown[]) => decryptMock(...args),
}));

import {
  servePlatformPostThumbnail,
  __resetThumbnailHealStateForTests,
  HEAL_FAILURE_TTL_MS,
  type HealablePost,
} from "@/lib/platform-posts/thumbnail-heal";

const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00]).buffer;
const STORED_URL = "https://p16-sign.tiktokcdn-us.com/old.jpeg?x-expires=1";
const FRESH_URL = "https://p16-sign.tiktokcdn-us.com/fresh.jpeg?x-expires=2";

function imageResponse() {
  return {
    status: 200,
    data: IMAGE_BYTES,
    headers: { "content-type": "image/jpeg" },
  };
}

function tiktokPost(overrides: Partial<HealablePost> = {}): HealablePost {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    platformPostId: "7345678901234567890",
    mediaUrl: STORED_URL,
    permalinkUrl: null,
    account: {
      username: "eason.lifts",
      provider: "POST_FOR_ME",
      accessToken: null,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetThumbnailHealStateForTests();
  // Default: the durable byte-mirror fails, so the pre-existing cases below
  // assert ONLY the ephemeral first write. The durable-upgrade suite at the
  // bottom opts into a successful mirror explicitly.
  mirrorBytesMock.mockResolvedValue(null);
  decryptMock.mockImplementation(() => {
    throw new Error("not decryptable");
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("stored-URL fast path", () => {
  it("serves the stored bytes with caching and contacts NO recovery upstream", async () => {
    axiosGet.mockResolvedValueOnce(imageResponse());

    const res = await servePlatformPostThumbnail(tiktokPost());

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(postUpdate).not.toHaveBeenCalled();
  });
});

describe("TikTok refresh (expired stored URL)", () => {
  it("fetches oEmbed with the CONSTRUCTED canonical URL, persists the fresh URL, serves the bytes", async () => {
    axiosGet
      .mockRejectedValueOnce(new Error("403 signature expired")) // stored
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } }) // oEmbed
      .mockResolvedValueOnce(imageResponse()); // fresh bytes

    const res = await servePlatformPostThumbnail(tiktokPost());

    expect(res.status).toBe(200);
    const [oembedUrl, oembedCfg] = axiosGet.mock.calls[1] as [
      string,
      { params: { url: string } },
    ];
    expect(oembedUrl).toContain("tiktok.com/oembed");
    expect(oembedCfg.params.url).toBe(
      "https://www.tiktok.com/@eason.lifts/video/7345678901234567890",
    );
    // Persisted BEFORE the byte fetch returned — the row stops pointing at
    // a known-dead URL.
    expect(postUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pp-1" },
        // `thumbnailMirroredAt: null` is the TRUTH at this instant: the fresh
        // url is still an EPHEMERAL platform CDN url. The durable mirror
        // lands in a second write, below.
        data: { mediaUrl: FRESH_URL, thumbnailMirroredAt: null },
      }),
    );
  });

  it("prefers the STORED permalink (B3) as the oEmbed canonical URL", async () => {
    axiosGet
      .mockRejectedValueOnce(new Error("expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce(imageResponse());

    await servePlatformPostThumbnail(
      tiktokPost({
        permalinkUrl: "https://www.tiktok.com/@eason.lifts/video/999",
      }),
    );

    const [, oembedCfg] = axiosGet.mock.calls[1] as [
      string,
      { params: { url: string } },
    ];
    expect(oembedCfg.params.url).toBe(
      "https://www.tiktok.com/@eason.lifts/video/999",
    );
  });

  it("no canonical URL constructible (legacy row, no handle, no permalink) → 404, no oEmbed call", async () => {
    axiosGet.mockRejectedValueOnce(new Error("expired"));

    const res = await servePlatformPostThumbnail(
      tiktokPost({
        account: { username: "", provider: "POST_FOR_ME", accessToken: null },
      }),
    );

    expect(res.status).toBe(404);
    expect(axiosGet).toHaveBeenCalledTimes(1); // stored URL only
  });
});

describe("Instagram refresh", () => {
  it("direct accounts use the Graph media endpoint with the ACCOUNT token and backfill a missing permalink", async () => {
    decryptMock.mockReturnValue("plain-graph-token");
    axiosGet
      .mockRejectedValueOnce(new Error("expired")) // stored
      .mockResolvedValueOnce({
        data: {
          thumbnail_url: FRESH_URL,
          permalink: "https://www.instagram.com/reel/DAbCd123xYz/",
        },
      }) // Graph media endpoint
      .mockResolvedValueOnce(imageResponse()); // fresh bytes

    const res = await servePlatformPostThumbnail(
      tiktokPost({
        platform: "INSTAGRAM",
        platformPostId: "18354684430209500",
        permalinkUrl: null,
        account: {
          username: "alice",
          provider: "META_DIRECT",
          accessToken: "encrypted-token",
        },
      }),
    );

    expect(res.status).toBe(200);
    const [graphUrl, graphCfg] = axiosGet.mock.calls[1] as [
      string,
      { params: { fields: string; access_token: string } },
    ];
    expect(graphUrl).toContain("graph.instagram.com");
    expect(graphUrl).toContain("18354684430209500");
    expect(graphCfg.params.fields).toContain("thumbnail_url");
    expect(graphCfg.params.access_token).toBe("plain-graph-token");
    // Fresh mediaUrl + the bonus B3 permalink backfill in one write.
    expect(postUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          mediaUrl: FRESH_URL,
          thumbnailMirroredAt: null,
          permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
        },
      }),
    );
  });

  it("PFM accounts (no Graph token) recover via app-token oEmbed when a permalink is stored", async () => {
    process.env.INSTAGRAM_APP_ID = "app-id";
    process.env.INSTAGRAM_APP_SECRET = "app-secret";
    axiosGet
      .mockRejectedValueOnce(new Error("expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } }) // oEmbed
      .mockResolvedValueOnce(imageResponse());

    const res = await servePlatformPostThumbnail(
      tiktokPost({
        platform: "INSTAGRAM",
        platformPostId: "18354684430209500",
        permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
      }),
    );

    expect(res.status).toBe(200);
    const [oembedUrl, oembedCfg] = axiosGet.mock.calls[1] as [
      string,
      { params: { url: string; access_token: string } },
    ];
    expect(oembedUrl).toContain("instagram_oembed");
    expect(oembedCfg.params.url).toBe(
      "https://www.instagram.com/reel/DAbCd123xYz/",
    );
    expect(oembedCfg.params.access_token).toBe("app-id|app-secret");
  });

  it("PFM IG row with NO stored permalink has no recovery path → 404", async () => {
    axiosGet.mockRejectedValueOnce(new Error("expired"));

    const res = await servePlatformPostThumbnail(
      tiktokPost({
        platform: "INSTAGRAM",
        platformPostId: "18354684430209500",
        permalinkUrl: null,
      }),
    );

    expect(res.status).toBe(404);
    expect(axiosGet).toHaveBeenCalledTimes(1);
  });
});

describe("YouTube refresh", () => {
  it("repoints at the deterministic i.ytimg.com URL without any API call", async () => {
    axiosGet
      .mockRejectedValueOnce(new Error("broken legacy url")) // stored
      .mockResolvedValueOnce(imageResponse()); // i.ytimg bytes

    const res = await servePlatformPostThumbnail(
      tiktokPost({ platform: "YOUTUBE", platformPostId: "dQw4w9WgXcQ" }),
    );

    expect(res.status).toBe(200);
    expect(axiosGet).toHaveBeenCalledTimes(2); // stored + bytes, NO oEmbed
    expect(postUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          mediaUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          thumbnailMirroredAt: null,
        },
      }),
    );
  });
});

describe("concurrent dedupe + failure negative-cache", () => {
  it("two CONCURRENT heals for one post share ONE oEmbed refresh", async () => {
    let oembedCalls = 0;
    axiosGet.mockImplementation(async (url: string) => {
      if (url === STORED_URL) throw new Error("expired");
      if (url.includes("/oembed")) {
        oembedCalls++;
        await new Promise((r) => setTimeout(r, 10));
        return { data: { thumbnail_url: FRESH_URL } };
      }
      if (url === FRESH_URL) return imageResponse();
      throw new Error(`unexpected url ${url}`);
    });

    const [a, b] = await Promise.all([
      servePlatformPostThumbnail(tiktokPost()),
      servePlatformPostThumbnail(tiktokPost()),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(oembedCalls).toBe(1);
  });

  it("a failed heal is negative-cached: the next request 404s with ZERO upstream calls", async () => {
    // FACEBOOK has no recovery path → guaranteed failure after the stored try.
    axiosGet.mockRejectedValue(new Error("expired"));
    const post = tiktokPost({ platform: "FACEBOOK" });

    const first = await servePlatformPostThumbnail(post);
    expect(first.status).toBe(404);
    expect(axiosGet).toHaveBeenCalledTimes(1);

    const second = await servePlatformPostThumbnail(post);
    expect(second.status).toBe(404);
    expect(axiosGet).toHaveBeenCalledTimes(1); // nothing new — capped
  });

  it("the negative cache EXPIRES after the TTL and healing is retried", async () => {
    vi.useFakeTimers();
    axiosGet.mockRejectedValue(new Error("expired"));
    const post = tiktokPost({ platform: "FACEBOOK" });

    await servePlatformPostThumbnail(post);
    expect(axiosGet).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(HEAL_FAILURE_TTL_MS + 1);

    await servePlatformPostThumbnail(post);
    expect(axiosGet).toHaveBeenCalledTimes(2); // stored URL re-tried
  });
});

describe("persist is best-effort", () => {
  it("still serves the healed bytes when the row write fails", async () => {
    postUpdate.mockRejectedValueOnce(new Error("db hiccup"));
    axiosGet
      .mockRejectedValueOnce(new Error("expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce(imageResponse());

    const res = await servePlatformPostThumbnail(tiktokPost());

    expect(res.status).toBe(200);
  });
});

describe("durable byte-mirror after a heal (PlatformPost)", () => {
  const DURABLE =
    "https://media.rippleugc.com/inspiration/example-videos/pp-1.jpg";

  it("mirrors the bytes it JUST fetched and repoints the row at the durable url", async () => {
    // Before this, the heal only ever swapped one EXPIRING url for another,
    // so the same post rotted again on the next signature expiry and needed
    // healing forever. The mirror reuses the bytes already in hand — it must
    // NOT trigger a second download.
    mirrorBytesMock.mockResolvedValue(DURABLE);
    axiosGet
      .mockRejectedValueOnce(new Error("403 signature expired")) // stored
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } }) // oEmbed
      .mockResolvedValueOnce(imageResponse()); // fresh bytes

    const res = await servePlatformPostThumbnail(tiktokPost());

    expect(res.status).toBe(200);
    // Exactly 3 upstream calls: stored + oEmbed + bytes. No 4th download.
    expect(axiosGet).toHaveBeenCalledTimes(3);
    expect(mirrorBytesMock).toHaveBeenCalledTimes(1);
    expect(mirrorBytesMock.mock.calls[0][0]).toBe("pp-1");

    // Two writes: the ephemeral improvement, then the durable upgrade.
    expect(postUpdate).toHaveBeenCalledTimes(2);
    expect(postUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: "pp-1" },
        data: { mediaUrl: DURABLE, thumbnailMirroredAt: expect.any(Date) },
      }),
    );
  });

  it("leaves the row on the fresh ephemeral url when the mirror fails — and never throws", async () => {
    mirrorBytesMock.mockResolvedValue(null);
    axiosGet
      .mockRejectedValueOnce(new Error("403 signature expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce(imageResponse());

    const res = await servePlatformPostThumbnail(tiktokPost());

    expect(res.status).toBe(200); // bytes still served
    expect(postUpdate).toHaveBeenCalledTimes(1); // no durable upgrade write
  });

  it("a THROWING mirror still serves the bytes (best-effort, never blocks)", async () => {
    mirrorBytesMock.mockRejectedValue(new Error("S3 down"));
    axiosGet
      .mockRejectedValueOnce(new Error("403 signature expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce(imageResponse());

    const res = await servePlatformPostThumbnail(tiktokPost());

    expect(res.status).toBe(200);
  });
});
