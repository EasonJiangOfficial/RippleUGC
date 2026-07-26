/**
 * lib/posting/__tests__/youtube-video-host.test.ts
 *
 * `publishToYouTube` streams the source video bytes itself, so its SSRF guard
 * decides which hosts our own worker will fetch.
 *
 * The guard previously allowed ONLY `<bucket>.s3.<region>.amazonaws.com` — but
 * the caller passes `getPublicUrl(storagePath)`, which emits
 * `https://media.rippleugc.com/…` wherever MEDIA_CDN_URL is set (i.e. every
 * environment that actually publishes). The path is dormant rather than
 * observed-broken only because production has 0 YOUTUBE_DIRECT connected
 * accounts; a REVIEWER connecting a channel routes straight here.
 *
 * These tests pin both halves: the CDN host is accepted, and the guard stays
 * tight against everything else.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const axiosGet = vi.hoisted(() => vi.fn());
const axiosPost = vi.hoisted(() => vi.fn());
const axiosPut = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({
  default: { get: axiosGet, post: axiosPost, put: axiosPut },
  isAxiosError: () => false,
}));

import { publishToYouTube } from "@/lib/posting/youtube";

const ORIGINAL_ENV = { ...process.env };
const CDN = "https://media.rippleugc.com";
const BARE = "https://auto-ugc-test.s3.us-east-1.amazonaws.com";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.S3_BUCKET_NAME = "auto-ugc-test";
  process.env.AWS_REGION = "us-east-1";
  process.env.MEDIA_CDN_URL = CDN;

  axiosPost.mockResolvedValue({
    status: 200,
    headers: { location: "https://upload.googleapis.com/session/1" },
  });
  axiosGet.mockResolvedValue({ data: "stream", headers: { "content-length": "10" } });
  axiosPut.mockResolvedValue({ data: { id: "yt-video-1" } });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const publish = (videoUrl: string) =>
  publishToYouTube("token", videoUrl, "Title", "Description", {});

describe("publishToYouTube — allowed source hosts", () => {
  it("ACCEPTS the CDN host that getPublicUrl emits in production", async () => {
    // Before this fix, this call threw "blocked SSRF" on the app's own URL.
    const res = await publish(`${CDN}/user/clip.mp4`);
    expect(res).toEqual({ platformPostId: "yt-video-1" });
    expect(axiosGet).toHaveBeenCalledWith(
      `${CDN}/user/clip.mp4`,
      expect.objectContaining({ responseType: "stream" }),
    );
  });

  it("host-swaps a bare-bucket URL onto the CDN before streaming", async () => {
    await publish(`${BARE}/user/clip.mp4`);
    const fetched = axiosGet.mock.calls[0][0] as string;
    expect(fetched).toBe(`${CDN}/user/clip.mp4`);
    // REGRESSION GUARD — streaming from the bare bucket breaks once it's private.
    expect(fetched).not.toContain("amazonaws.com");
  });

  it("still accepts the bare bucket host when MEDIA_CDN_URL is unset (dev)", async () => {
    delete process.env.MEDIA_CDN_URL;
    await publish(`${BARE}/user/clip.mp4`);
    expect(axiosGet.mock.calls[0][0]).toBe(`${BARE}/user/clip.mp4`);
  });
});

describe("publishToYouTube — the SSRF guard is still tight", () => {
  it("rejects a foreign host", async () => {
    await expect(publish("https://evil.example.com/x.mp4")).rejects.toThrow(
      /blocked SSRF/,
    );
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("rejects a host that merely SUFFIXES the CDN host", async () => {
    await expect(
      publish("https://media.rippleugc.com.evil.test/x.mp4"),
    ).rejects.toThrow(/blocked SSRF/);
  });

  it("rejects a DIFFERENT S3 bucket, not just any *.amazonaws.com", async () => {
    delete process.env.MEDIA_CDN_URL;
    await expect(
      publish("https://someone-elses-bucket.s3.us-east-1.amazonaws.com/x.mp4"),
    ).rejects.toThrow(/blocked SSRF/);
  });

  it("rejects non-https and unparseable URLs", async () => {
    await expect(publish("http://media.rippleugc.com/x.mp4")).rejects.toThrow(
      /must be https/,
    );
    await expect(publish("not a url")).rejects.toThrow(/not a valid URL/);
  });
});
