/**
 * lib/inspiration/__tests__/heal-thumbnail-cdn-normalize.test.ts
 *
 * `serveHealingThumbnail` is the server-side fetch behind /api/thumbnail and
 * /api/marketplace/thumbnail. It reads a PERSISTED thumbnail URL and GETs it
 * anonymously — so every row still holding a bare
 * `<bucket>.s3.<region>.amazonaws.com` URL would 403 the moment the bucket
 * blocks public access, fall through to the PAID recovery ladder (a RapidAPI
 * scrape per Instagram tile), and end at a blank 1×1 pixel.
 *
 * These tests pin the host that is actually fetched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { update: vi.fn(async () => ({})) },
    publicCreatorVideo: { update: vi.fn(async () => ({})) },
    trendingFormatExampleVideo: { update: vi.fn(async () => ({})) },
    platformPost: { update: vi.fn(async () => ({})) },
  },
}));

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { get: axiosGet }, isAxiosError: vi.fn() }));

const fetchInstagramPostViaRapidApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: fetchInstagramPostViaRapidApiMock,
}));

const mirrorThumbnailBytesMock = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@/lib/inspiration/thumbnail-mirror", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >();
  return { ...actual, mirrorThumbnailBytes: mirrorThumbnailBytesMock };
});

import { serveHealingThumbnail } from "@/lib/inspiration/heal-thumbnail";

const ORIGINAL_ENV = { ...process.env };
const CDN = "https://media.rippleugc.com";
const BARE = "https://auto-ugc-test.s3.us-east-1.amazonaws.com";

/** A successful image response from the stored URL. */
function imageOk() {
  return {
    status: 200,
    data: Buffer.from("jpeg-bytes"),
    headers: { "content-type": "image/jpeg" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MEDIA_CDN_URL = CDN;
  fetchInstagramPostViaRapidApiMock.mockResolvedValue(null);
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("serveHealingThumbnail — persisted bare-bucket URLs are read via the CDN", () => {
  it("fetches the CDN host, not the bucket host, for a bare-bucket row", async () => {
    axiosGet.mockResolvedValue(imageOk());

    const res = await serveHealingThumbnail("row-1", "TREND_VIDEO", {
      thumbnailUrl: `${BARE}/inspiration/example-videos/k.jpg`,
      postUrl: "https://www.tiktok.com/@a/video/1",
      platform: "TIKTOK",
    });

    expect(res.status).toBe(200);
    expect(axiosGet).toHaveBeenCalledTimes(1);
    const fetched = axiosGet.mock.calls[0][0] as string;
    expect(fetched).toBe(`${CDN}/inspiration/example-videos/k.jpg`);
    // REGRESSION GUARD — a bare-bucket GET here is a silent, paid failure.
    expect(fetched).not.toContain("amazonaws.com");
  });

  it("does NOT re-mirror a bare-bucket row it just served (still 'durable')", async () => {
    // Durability is about the object's lifetime, not anonymous readability —
    // re-downloading + re-uploading bytes we already own would be pure waste.
    axiosGet.mockResolvedValue(imageOk());
    await serveHealingThumbnail("row-1", "TREND_VIDEO", {
      thumbnailUrl: `${BARE}/inspiration/example-videos/k.jpg`,
      postUrl: null,
      platform: "TIKTOK",
    });
    expect(mirrorThumbnailBytesMock).not.toHaveBeenCalled();
  });

  it("leaves an ephemeral platform CDN URL exactly as stored", async () => {
    axiosGet.mockResolvedValue(imageOk());
    const ephemeral = "https://p16.tiktokcdn.com/x.jpg?sig=abc";
    await serveHealingThumbnail("row-2", "TREND_VIDEO", {
      thumbnailUrl: ephemeral,
      postUrl: null,
      platform: "TIKTOK",
    });
    expect(axiosGet.mock.calls[0][0]).toBe(ephemeral);
  });

  it("falls back to the stored bare-bucket URL when MEDIA_CDN_URL is unset", async () => {
    delete process.env.MEDIA_CDN_URL;
    axiosGet.mockResolvedValue(imageOk());
    const stored = `${BARE}/inspiration/example-videos/k.jpg`;
    await serveHealingThumbnail("row-3", "TREND_VIDEO", {
      thumbnailUrl: stored,
      postUrl: null,
      platform: "TIKTOK",
    });
    expect(axiosGet.mock.calls[0][0]).toBe(stored);
  });

  it("still serves the terminal pixel when the CDN read itself fails", async () => {
    axiosGet.mockRejectedValue(new Error("403"));
    const res = await serveHealingThumbnail("row-4", "TREND_VIDEO", {
      thumbnailUrl: `${BARE}/inspiration/example-videos/k.jpg`,
      postUrl: null,
      platform: "TIKTOK",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("image/");
  });
});
