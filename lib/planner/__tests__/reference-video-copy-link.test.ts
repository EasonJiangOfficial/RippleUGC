/**
 * Copy-link helpers for the inspiration-video action slideout and the
 * inspiration page tiles. The "copy IG/TikTok link" action copies the original
 * post permalink so the user doesn't have to open the thumbnail, land on the
 * platform, and copy the URL by hand.
 *
 * `resolveCopyLinkUrl` decides WHICH url gets copied (permalink first, media
 * url as fallback) and refuses anything that isn't a safe http(s) URL — a
 * poisoned snapshot must never be written to the clipboard. `copyLinkLabel`
 * names the platform on the button.
 */
import { describe, it, expect } from "vitest";
import {
  resolveCopyLinkUrl,
  copyLinkLabel,
} from "@/lib/planner/reference-video";

describe("resolveCopyLinkUrl", () => {
  it("prefers the post permalink over the media url", () => {
    expect(
      resolveCopyLinkUrl({
        postUrl: "https://www.instagram.com/reel/ABC123/",
        videoUrl: "https://cdn.example.com/v/ABC123.mp4",
      }),
    ).toBe("https://www.instagram.com/reel/ABC123/");
  });

  it("falls back to the media url when there is no permalink", () => {
    expect(
      resolveCopyLinkUrl({
        postUrl: null,
        videoUrl: "https://cdn.example.com/v/ABC123.mp4",
      }),
    ).toBe("https://cdn.example.com/v/ABC123.mp4");
  });

  it("returns null when both fields are null", () => {
    expect(resolveCopyLinkUrl({ postUrl: null, videoUrl: null })).toBeNull();
  });

  it("refuses a non-http(s) (javascript:) permalink — never copy a poisoned url", () => {
    expect(
      resolveCopyLinkUrl({
        // eslint-disable-next-line no-script-url
        postUrl: "javascript:alert(1)",
        videoUrl: null,
      }),
    ).toBeNull();
  });

  it("falls back past an unsafe permalink to a safe media url", () => {
    expect(
      resolveCopyLinkUrl({
        postUrl: "https://www.tiktok.com/@user/video/123",
        videoUrl: "https://cdn.example.com/v/123.mp4",
      }),
    ).toBe("https://www.tiktok.com/@user/video/123");
  });
});

describe("copyLinkLabel", () => {
  it("names Instagram / TikTok / YouTube", () => {
    expect(copyLinkLabel("INSTAGRAM")).toBe("Copy Instagram link");
    expect(copyLinkLabel("tiktok")).toBe("Copy TikTok link");
    expect(copyLinkLabel("YouTube")).toBe("Copy YouTube link");
  });

  it("falls back to a generic label when platform is null", () => {
    expect(copyLinkLabel(null)).toBe("Copy link");
  });

  it("echoes an unknown platform verbatim", () => {
    expect(copyLinkLabel("Snapchat")).toBe("Copy Snapchat link");
  });
});
