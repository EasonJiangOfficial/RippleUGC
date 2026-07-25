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
    // 14 digits (not 15+) so the FIX-2 leaked-numeric-pk guard (see the
    // dedicated describe block below) doesn't reject the Instagram side —
    // this test is purely about the platform prefix preventing a cross-
    // platform collision, a separate concern from FIX 2.
    const ig = mediaKeyFromUrl("https://www.instagram.com/reel/12345678901234/");
    const tt = mediaKeyFromUrl("https://www.tiktok.com/@user/video/12345678901234");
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

describe("mediaKeyFromUrl — FIX 1: youtu.be no longer treats any first path segment as the id", () => {
  // Reproduced collisions from the review: parseVideoUrl's youtu.be branch
  // used to take url.pathname's first segment with NO validation, so
  // /shorts/<id>, /live/<id>, and /watch?v=<id> shaped youtu.be links all
  // "extracted" the literal word (6/4/5 chars) as the video id — two
  // genuinely different videos collapsing onto e.g. YOUTUBE:shorts. A real
  // YouTube id is always exactly 11 chars, so none of these words pass and
  // every pair below is now a safe miss (null), never a shared key.
  it("youtu.be/shorts/<id> pair no longer collides", () => {
    const a = mediaKeyFromUrl("https://youtu.be/shorts/AAAAAAAAAAA");
    const b = mediaKeyFromUrl("https://youtu.be/shorts/BBBBBBBBBBB");
    expect(a).toBeNull();
    expect(b).toBeNull();
  });

  it("youtu.be/live/<id> pair no longer collides", () => {
    const a = mediaKeyFromUrl("https://youtu.be/live/AAAAAAAAAAA");
    const b = mediaKeyFromUrl("https://youtu.be/live/BBBBBBBBBBB");
    expect(a).toBeNull();
    expect(b).toBeNull();
  });

  it("youtu.be/watch?v=<id> pair no longer collides", () => {
    const a = mediaKeyFromUrl("https://youtu.be/watch?v=AAAAAAAAAAA");
    const b = mediaKeyFromUrl("https://youtu.be/watch?v=BBBBBBBBBBB");
    expect(a).toBeNull();
    expect(b).toBeNull();
  });

  it("a genuine 11-char youtu.be id still keys normally (not over-rejected)", () => {
    expect(mediaKeyFromUrl("https://youtu.be/dQw4w9WgXcQ")).toEqual({
      key: "YOUTUBE:dQw4w9WgXcQ",
      platform: "YOUTUBE",
    });
  });
});

describe("mediaKeyFromUrl — FIX 2: a leaked numeric Instagram pk must not key a cache row", () => {
  // lib/scrape/instagram-inspiration.ts's (and pfm-preferred.ts's) fallback
  // postUrl construction embeds `media.pk ?? media.id` directly in the URL
  // when no code/shortcode is available — and that pk was read as a JS
  // `number`, so two DIFFERENT real Instagram media ids can round to the
  // SAME digit string above 2^53 (9007199254740992): both
  // Number("9007199254740993") and Number("9007199254740992") stringify
  // back to "9007199254740992". Without this guard both would key
  // identically — a false match. With it, any 15+ digit Instagram id is
  // always a safe miss.
  it("a long (15+) digit Instagram id is rejected, never keys a leaked/rounded numeric pk", () => {
    expect(
      mediaKeyFromUrl("https://www.instagram.com/reel/9007199254740993/"),
    ).toBeNull();
    expect(
      mediaKeyFromUrl("https://www.instagram.com/reel/9007199254740992/"),
    ).toBeNull();
  });

  it("a normal (non-numeric) Instagram shortcode is unaffected", () => {
    expect(mediaKeyFromUrl("https://www.instagram.com/reel/ABC123/")).toEqual({
      key: "INSTAGRAM:ABC123",
      platform: "INSTAGRAM",
    });
  });

  it("a short (< 15 digit) all-numeric Instagram id is still accepted", () => {
    expect(
      mediaKeyFromUrl("https://www.instagram.com/reel/12345678901/"),
    ).toEqual({ key: "INSTAGRAM:12345678901", platform: "INSTAGRAM" });
  });

  it("the guard is INSTAGRAM-only: a 19-digit TikTok id still keys normally", () => {
    expect(
      mediaKeyFromUrl(
        "https://www.tiktok.com/@user/video/1234567890123456789",
      ),
    ).toEqual({ key: "TIKTOK:1234567890123456789", platform: "TIKTOK" });
  });
});

describe("mediaKeyFromUrl — FIX 3: silent id truncation must not produce a shared key", () => {
  // Reproduced: parseVideoUrl's Instagram regex `[\w-]+` stops matching at
  // the first char outside that class, so /reel/ABC.123/ and /reel/ABC/ both
  // "extracted" the id ABC — a false match between two different
  // shortcodes. Re-verifying the id against the raw url segment rejects the
  // truncated one instead.
  it("/reel/ABC.123/ is rejected (truncation detected), while /reel/ABC/ still keys normally", () => {
    const truncated = mediaKeyFromUrl("https://www.instagram.com/reel/ABC.123/");
    const short = mediaKeyFromUrl("https://www.instagram.com/reel/ABC/");
    expect(truncated).toBeNull();
    expect(short).toEqual({ key: "INSTAGRAM:ABC", platform: "INSTAGRAM" });
  });

  it("a query string glued directly after a truncatable char is also rejected", () => {
    expect(
      mediaKeyFromUrl("https://www.instagram.com/reel/ABC.123?igsh=xyz"),
    ).toBeNull();
  });
});

describe("mediaKeyFromUrl — legitimate URL forms are NOT over-rejected by the new guards", () => {
  it("canonical youtu.be, youtube.com/watch, and youtube.com/shorts all key correctly", () => {
    expect(mediaKeyFromUrl("https://youtu.be/dQw4w9WgXcQ")).toEqual({
      key: "YOUTUBE:dQw4w9WgXcQ",
      platform: "YOUTUBE",
    });
    expect(
      mediaKeyFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toEqual({ key: "YOUTUBE:dQw4w9WgXcQ", platform: "YOUTUBE" });
    expect(
      mediaKeyFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
    ).toEqual({ key: "YOUTUBE:dQw4w9WgXcQ", platform: "YOUTUBE" });
  });

  it.each(["reel", "reels", "p", "tv"] as const)(
    "Instagram /%s/ forms key correctly with and without a trailing slash, and with a query string",
    (kind) => {
      const expected = { key: "INSTAGRAM:ABC123", platform: "INSTAGRAM" };
      expect(mediaKeyFromUrl(`https://www.instagram.com/${kind}/ABC123`)).toEqual(
        expected,
      );
      expect(
        mediaKeyFromUrl(`https://www.instagram.com/${kind}/ABC123/`),
      ).toEqual(expected);
      expect(
        mediaKeyFromUrl(
          `https://www.instagram.com/${kind}/ABC123/?igsh=xyz&utm_source=ig_web_copy_link`,
        ),
      ).toEqual(expected);
    },
  );

  it("a TikTok /video/<19 digits> URL still keys — the FIX-2 digit guard is IG-only", () => {
    expect(
      mediaKeyFromUrl(
        "https://www.tiktok.com/@someuser/video/7123456789012345678",
      ),
    ).toEqual({ key: "TIKTOK:7123456789012345678", platform: "TIKTOK" });
  });
});
