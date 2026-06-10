/**
 * Tests for GET /api/thumbnail — the SELF-HEALING inspiration thumbnail route.
 *
 * Covers the contract documented in route.ts:
 *  - `type` selects the source model: TREND_VIDEO, PUBLIC_CREATOR_VIDEO
 *    (default / unknown back-compat), and the newly-added
 *    TRENDING_FORMAT_EXAMPLE (TrendingFormatExampleVideo rows rendered by
 *    TrendingFormatCard).
 *  - Stored-URL happy path: serves bytes; a non-durable stored URL is mirrored
 *    and the row repointed at the durable URL; an already-durable URL is NOT
 *    re-mirrored.
 *  - Recovery path (Instagram oEmbed): when the stored URL is expired, the
 *    FRESH oEmbed URL is persisted to the row EVEN WHEN the durable mirror
 *    fails — the row must never stay pointed at a known-dead URL just because
 *    storage hiccuped.
 *  - Total failure → transparent 1x1 pixel (200), never a broken image.
 *
 * The recovery path uses ONLY free IG oEmbed (graph.facebook.com) — these
 * tests pin that by asserting no other upstream is contacted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const trendFindUnique = vi.hoisted(() => vi.fn());
const trendUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const pcvFindUnique = vi.hoisted(() => vi.fn());
const pcvUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const tfevFindUnique = vi.hoisted(() => vi.fn());
const tfevUpdate = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { findUnique: trendFindUnique, update: trendUpdate },
    publicCreatorVideo: { findUnique: pcvFindUnique, update: pcvUpdate },
    trendingFormatExampleVideo: {
      findUnique: tfevFindUnique,
      update: tfevUpdate,
    },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    session: {},
    userId: "user-1",
    error: null,
  })),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({
    allowed: true,
    remaining: 299,
    retryAfterSec: 0,
  })),
}));

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { get: axiosGet } }));

// Keep isDurableThumbnailUrl REAL (pure string ops) so the route's
// "already durable → skip mirror" guard is exercised; mock only the
// byte-mirror, which the failure-path tests need to control.
const mirrorBytesMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnailBytes: mirrorBytesMock };
});

import { GET } from "@/app/api/thumbnail/route";

function makeReq(params: Record<string, string>): NextRequest {
  const qs = new URLSearchParams(params).toString();
  return new NextRequest(`http://localhost/api/thumbnail${qs ? `?${qs}` : ""}`);
}

const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00]).buffer;
const DURABLE_URL =
  "https://media.rippleugc.com/inspiration/example-videos/x.jpg";
const EPHEMERAL_URL = "https://scontent.cdninstagram.com/v/old.jpg?sig=abc";
const FRESH_URL = "https://scontent.cdninstagram.com/v/fresh.jpg?sig=new";

/** axios.get success result carrying image bytes. */
function imageResponse() {
  return {
    status: 200,
    data: IMAGE_BYTES,
    headers: { "content-type": "image/jpeg" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mirrorBytesMock.mockResolvedValue(null);
});

describe("GET /api/thumbnail — source model routing", () => {
  it("type=TRENDING_FORMAT_EXAMPLE loads from trendingFormatExampleVideo and serves the stored bytes", async () => {
    tfevFindUnique.mockResolvedValue({
      thumbnailUrl: DURABLE_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      platform: "INSTAGRAM",
    });
    axiosGet.mockResolvedValueOnce(imageResponse());

    const res = await GET(makeReq({ id: "ev1", type: "TRENDING_FORMAT_EXAMPLE" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(tfevFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "ev1" } }),
    );
    // Only the TFEV model is consulted.
    expect(trendFindUnique).not.toHaveBeenCalled();
    expect(pcvFindUnique).not.toHaveBeenCalled();
    // Already durable → no re-mirror, no row write.
    expect(mirrorBytesMock).not.toHaveBeenCalled();
    expect(tfevUpdate).not.toHaveBeenCalled();
  });

  it("type=TREND_VIDEO loads from trendVideo", async () => {
    trendFindUnique.mockResolvedValue({
      thumbnailUrl: DURABLE_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      platform: "INSTAGRAM",
    });
    axiosGet.mockResolvedValueOnce(imageResponse());

    const res = await GET(makeReq({ id: "tv1", type: "TREND_VIDEO" }));

    expect(res.status).toBe(200);
    expect(trendFindUnique).toHaveBeenCalled();
    expect(pcvFindUnique).not.toHaveBeenCalled();
    expect(tfevFindUnique).not.toHaveBeenCalled();
  });

  it("missing/unknown type falls back to publicCreatorVideo (back-compat)", async () => {
    pcvFindUnique.mockResolvedValue({
      thumbnailUrl: DURABLE_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      creator: { platform: "INSTAGRAM" },
    });
    axiosGet.mockResolvedValue(imageResponse());

    await GET(makeReq({ id: "v1" }));
    await GET(makeReq({ id: "v1", type: "BOGUS" }));

    expect(pcvFindUnique).toHaveBeenCalledTimes(2);
    expect(trendFindUnique).not.toHaveBeenCalled();
    expect(tfevFindUnique).not.toHaveBeenCalled();
  });

  it("404s when the row does not exist", async () => {
    tfevFindUnique.mockResolvedValue(null);
    const res = await GET(makeReq({ id: "nope", type: "TRENDING_FORMAT_EXAMPLE" }));
    expect(res.status).toBe(404);
  });

  it("400s when id is missing", async () => {
    const res = await GET(makeReq({}));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/thumbnail — self-healing mirror on stored-URL fetch", () => {
  it("mirrors a non-durable stored URL and repoints the TFEV row at the durable URL", async () => {
    tfevFindUnique.mockResolvedValue({
      thumbnailUrl: EPHEMERAL_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      platform: "INSTAGRAM",
    });
    axiosGet.mockResolvedValueOnce(imageResponse());
    mirrorBytesMock.mockResolvedValue(DURABLE_URL);

    const res = await GET(makeReq({ id: "ev1", type: "TRENDING_FORMAT_EXAMPLE" }));

    expect(res.status).toBe(200);
    expect(mirrorBytesMock).toHaveBeenCalledTimes(1);
    expect(tfevUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ev1" },
        data: { thumbnailUrl: DURABLE_URL },
      }),
    );
  });

  it("still serves the bytes when the mirror fails (no row write)", async () => {
    pcvFindUnique.mockResolvedValue({
      thumbnailUrl: EPHEMERAL_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      creator: { platform: "INSTAGRAM" },
    });
    axiosGet.mockResolvedValueOnce(imageResponse());
    mirrorBytesMock.mockResolvedValue(null); // storage hiccup

    const res = await GET(makeReq({ id: "v1" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(pcvUpdate).not.toHaveBeenCalled();
  });
});

describe("GET /api/thumbnail — Instagram oEmbed recovery", () => {
  function expiredRowWithOEmbedRecovery() {
    pcvFindUnique.mockResolvedValue({
      thumbnailUrl: EPHEMERAL_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      creator: { platform: "INSTAGRAM" },
    });
    // 1st: stored URL → expired. 2nd: oEmbed → fresh URL. 3rd: fresh image.
    axiosGet
      .mockRejectedValueOnce(new Error("403 URL signature expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce(imageResponse());
  }

  it("persists the FRESH oEmbed URL even when the durable mirror fails", async () => {
    expiredRowWithOEmbedRecovery();
    mirrorBytesMock.mockResolvedValue(null); // mirror upload fails

    const res = await GET(makeReq({ id: "v1", type: "PUBLIC_CREATOR_VIDEO" }));

    expect(res.status).toBe(200);
    // The fresh (still-ephemeral) URL was written so the row no longer points
    // at a known-dead URL — mirror failure must not block this.
    expect(pcvUpdate).toHaveBeenCalledTimes(1);
    expect(pcvUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "v1" },
        data: { thumbnailUrl: FRESH_URL },
      }),
    );
    // Recovery used the free oEmbed endpoint.
    const oembedCall = axiosGet.mock.calls[1];
    expect(String(oembedCall[0])).toContain("graph.facebook.com");
    expect(String(oembedCall[0])).toContain("instagram_oembed");
  });

  it("upgrades the row to the durable mirror URL when the mirror succeeds", async () => {
    expiredRowWithOEmbedRecovery();
    mirrorBytesMock.mockResolvedValue(DURABLE_URL);

    const res = await GET(makeReq({ id: "v1" }));

    expect(res.status).toBe(200);
    // 1st write: fresh ephemeral URL (immediate improvement);
    // 2nd write: durable mirror URL (never expires again).
    expect(pcvUpdate).toHaveBeenCalledTimes(2);
    expect(pcvUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { thumbnailUrl: FRESH_URL } }),
    );
    expect(pcvUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: { thumbnailUrl: DURABLE_URL } }),
    );
  });

  it("repoints a TREND_VIDEO row through the same recovery path", async () => {
    trendFindUnique.mockResolvedValue({
      thumbnailUrl: EPHEMERAL_URL,
      postUrl: "https://www.instagram.com/p/abc/",
      platform: "INSTAGRAM",
    });
    axiosGet
      .mockRejectedValueOnce(new Error("expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce(imageResponse());
    mirrorBytesMock.mockResolvedValue(null);

    const res = await GET(makeReq({ id: "tv1", type: "TREND_VIDEO" }));

    expect(res.status).toBe(200);
    expect(trendUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { thumbnailUrl: FRESH_URL } }),
    );
    expect(pcvUpdate).not.toHaveBeenCalled();
  });

  it("returns the transparent 1x1 pixel when every strategy fails", async () => {
    pcvFindUnique.mockResolvedValue({
      thumbnailUrl: EPHEMERAL_URL,
      postUrl: "https://www.tiktok.com/@x/video/1",
      creator: { platform: "TIKTOK" }, // no oEmbed recovery for TikTok
    });
    axiosGet.mockRejectedValue(new Error("expired"));

    const res = await GET(makeReq({ id: "v1" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/gif");
    // Stored URL only — no recovery upstream was contacted.
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(pcvUpdate).not.toHaveBeenCalled();
  });
});
