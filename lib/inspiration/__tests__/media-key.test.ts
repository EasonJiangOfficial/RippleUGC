/**
 * Tests for lib/inspiration/media-key.ts — the normalized media identity key
 * behind the cross-table transcript cache.
 *
 * Two halves, both load-bearing:
 *   - genuine URL variations (trailing slash, query params, /reel/ vs
 *     /reels/, protocol, www., host casing) must all collapse to the SAME
 *     key — otherwise the cache barely ever hits;
 *   - anything that could cause a FALSE MATCH must produce a DIFFERENT key
 *     (or null) — a wrong match serves one video's transcript for another,
 *     which is far worse than a miss.
 */
import { describe, it, expect } from "vitest";
import { mediaKeyFromUrl } from "@/lib/inspiration/media-key";

describe("mediaKeyFromUrl — genuine variants collapse to the SAME key", () => {
  it("trailing slash vs no trailing slash", () => {
    const a = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    const b = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123");
    expect(a).not.toBeNull();
    expect(a).toEqual(b);
  });

  it("query params (?igsh=...&utm_source=...) are dropped", () => {
    const a = mediaKeyFromUrl(
      "https://www.instagram.com/reel/ABC123/?igsh=xyz&utm_source=ig_web_copy_link",
    );
    const b = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    expect(a).toEqual(b);
  });

  it("/reel/ vs /reels/ fold to the same key", () => {
    const a = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    const b = mediaKeyFromUrl("https://www.instagram.com/reels/ABC123/");
    expect(a).toEqual(b);
  });

  it("http vs https", () => {
    const a = mediaKeyFromUrl("http://www.instagram.com/reel/ABC123/");
    const b = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    expect(a).toEqual(b);
  });

  it("www. vs bare host", () => {
    const a = mediaKeyFromUrl("https://instagram.com/reel/ABC123/");
    const b = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    expect(a).toEqual(b);
  });

  it("host casing (Instagram.com) is normalized", () => {
    const a = mediaKeyFromUrl("https://Instagram.com/reel/ABC123/");
    const b = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    expect(a).toEqual(b);
  });

  it("TikTok: trailing slash and query params collapse the same way", () => {
    const a = mediaKeyFromUrl(
      "https://www.tiktok.com/@user/video/1234567890123456789?is_from_webapp=1",
    );
    const b = mediaKeyFromUrl("https://www.tiktok.com/@user/video/1234567890123456789/");
    expect(a).toEqual(b);
  });

  it("YouTube: shorts URL with query params still keys on the id", () => {
    const a = mediaKeyFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share");
    const b = mediaKeyFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ");
    expect(a).toEqual(b);
  });
});

describe("mediaKeyFromUrl — must NOT over-match", () => {
  it("two genuinely different shortcodes produce different keys", () => {
    const a = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    const b = mediaKeyFromUrl("https://www.instagram.com/reel/XYZ789/");
    expect(a).not.toEqual(b);
  });

  it("CASE-SENSITIVITY: /reel/ABC123/ and /reel/abc123/ are DIFFERENT keys", () => {
    // The single most important anti-false-match assertion in this suite —
    // Instagram shortcodes are case-sensitive. Lowercasing the id would
    // silently collide two different videos into one cache row.
    const upper = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    const lower = mediaKeyFromUrl("https://www.instagram.com/reel/abc123/");
    expect(upper).not.toBeNull();
    expect(lower).not.toBeNull();
    expect(upper!.key).not.toBe(lower!.key);
  });

  it("YouTube ids are also case-sensitive", () => {
    const a = mediaKeyFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ");
    const b = mediaKeyFromUrl("https://www.youtube.com/shorts/dqw4w9wgxcq");
    expect(a!.key).not.toBe(b!.key);
  });

  it("an Instagram id and a TikTok id sharing the same digits produce different keys", () => {
    const ig = mediaKeyFromUrl("https://www.instagram.com/reel/1234567890123456789/");
    const tt = mediaKeyFromUrl("https://www.tiktok.com/@user/video/1234567890123456789");
    expect(ig).not.toBeNull();
    expect(tt).not.toBeNull();
    expect(ig!.key).not.toBe(tt!.key);
    // The platform is folded into the key itself.
    expect(ig!.key.startsWith("INSTAGRAM:")).toBe(true);
    expect(tt!.key.startsWith("TIKTOK:")).toBe(true);
  });

  it("an unparseable/unknown URL returns null, never a key", () => {
    expect(mediaKeyFromUrl("not a url at all")).toBeNull();
    expect(mediaKeyFromUrl("https://example.com/some/random/path")).toBeNull();
    expect(mediaKeyFromUrl("")).toBeNull();
  });

  it("a TikTok short link (vm./vt., id not extractable from the URL) returns null — a safe miss, never a guess", () => {
    expect(mediaKeyFromUrl("https://vm.tiktok.com/ZMabc123/")).toBeNull();
    expect(mediaKeyFromUrl("https://vt.tiktok.com/ZMabc123/")).toBeNull();
  });

  it("an ftp:// or otherwise non-http(s) protocol returns null", () => {
    expect(mediaKeyFromUrl("ftp://instagram.com/reel/ABC123/")).toBeNull();
  });
});

describe("mediaKeyFromUrl — return shape", () => {
  it("returns { key, platform } on a valid Instagram URL", () => {
    const result = mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/");
    expect(result).toEqual({ key: "INSTAGRAM:ABC123", platform: "INSTAGRAM" });
  });

  it("returns { key, platform } on a valid TikTok URL", () => {
    const result = mediaKeyFromUrl(
      "https://www.tiktok.com/@someuser/video/7123456789012345678",
    );
    expect(result).toEqual({
      key: "TIKTOK:7123456789012345678",
      platform: "TIKTOK",
    });
  });

  it("returns { key, platform } on a valid YouTube URL", () => {
    const result = mediaKeyFromUrl("https://youtu.be/dQw4w9WgXcQ");
    expect(result).toEqual({ key: "YOUTUBE:dQw4w9WgXcQ", platform: "YOUTUBE" });
  });
});
