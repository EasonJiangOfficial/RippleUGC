/**
 * resolveScanVideoUrl — turns a pasted link into a Sapient-fetchable video url.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockIg = vi.fn();
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: (...a: unknown[]) => mockIg(...a),
}));

import { resolveScanVideoUrl, driveDirectUrl } from "@/lib/sapient/resolve-video-url";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("driveDirectUrl", () => {
  it("converts a /file/d/<id>/view share link", () => {
    expect(driveDirectUrl("https://drive.google.com/file/d/ABC123_-x/view?usp=sharing"))
      .toBe("https://drive.google.com/uc?export=download&id=ABC123_-x");
  });
  it("converts an open?id=<id> link", () => {
    expect(driveDirectUrl("https://drive.google.com/open?id=XYZ789"))
      .toBe("https://drive.google.com/uc?export=download&id=XYZ789");
  });
  it("returns null for non-Drive urls", () => {
    expect(driveDirectUrl("https://example.com/v.mp4")).toBeNull();
    expect(driveDirectUrl("https://www.instagram.com/reel/ABC/")).toBeNull();
  });
});

describe("resolveScanVideoUrl", () => {
  it("resolves an Instagram reel page url to its direct CDN video url", async () => {
    mockIg.mockResolvedValue({ mediaUrl: "https://scontent.cdninstagram.com/o1/v/x.mp4" });
    const out = await resolveScanVideoUrl("https://www.instagram.com/reel/DYxftUqyxKl/?utm_source=ig_web");
    expect(out).toBe("https://scontent.cdninstagram.com/o1/v/x.mp4");
    expect(mockIg).toHaveBeenCalledWith("https://www.instagram.com/reel/DYxftUqyxKl/");
  });

  it("throws a helpful error when the IG video can't be resolved", async () => {
    mockIg.mockResolvedValue({ mediaUrl: null });
    await expect(resolveScanVideoUrl("https://www.instagram.com/p/ABC123/")).rejects.toThrow(/Instagram/i);
  });

  it("passes a Google Drive share link through as a direct download", async () => {
    const out = await resolveScanVideoUrl("https://drive.google.com/file/d/FILE9/view");
    expect(out).toBe("https://drive.google.com/uc?export=download&id=FILE9");
    expect(mockIg).not.toHaveBeenCalled();
  });

  it("passes TikTok + YouTube page urls through unchanged (Sapient resolves them)", async () => {
    const tt = "https://www.tiktok.com/@u/video/7639727603078778120";
    const yt = "https://www.youtube.com/shorts/abc123";
    expect(await resolveScanVideoUrl(tt)).toBe(tt);
    expect(await resolveScanVideoUrl(yt)).toBe(yt);
    expect(mockIg).not.toHaveBeenCalled();
  });

  it("passes a direct video url through unchanged", async () => {
    const direct = "https://cdn.example.com/clip.mp4";
    expect(await resolveScanVideoUrl(direct)).toBe(direct);
  });
});
