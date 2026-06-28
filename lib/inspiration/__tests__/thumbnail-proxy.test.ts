import { describe, it, expect } from "vitest";
import {
  isAllowlistedThumbnailHost,
  proxiedThumbUrl,
  selfHealingThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";

describe("isAllowlistedThumbnailHost", () => {
  it.each([
    "cdninstagram.com",
    "scontent.cdninstagram.com",
    "scontent-iad3-2.cdninstagram.com",
    "instagram.facebook.com",
    "tiktokcdn.com",
    "p16-sign.tiktokcdn-us.com",
    // Newly-added TikTok/ByteDance CDN zones (Fix C).
    "tiktokcdn-eu.com",
    "p16-sign-va.tiktokcdn-eu.com",
    "byteoversea.com",
    "p9-sign.byteoversea.com",
    "ibyteimg.com",
    "p3.ibyteimg.com",
    "tiktokv.com",
    "v16.tiktokv.com",
    "muscdn.com",
    "p16.muscdn.com",
    "lh3.googleusercontent.com",
    "static.xx.fbcdn.net",
  ])("accepts known CDN host: %s", (host) => {
    expect(isAllowlistedThumbnailHost(host)).toBe(true);
  });

  it.each([
    "s3.amazonaws.com",
    "evil.com",
    "fake-cdninstagram.com.attacker.io",
    "instagram.facebook.com.evil.com",
    "",
  ])("rejects non-CDN host: %s", (host) => {
    expect(isAllowlistedThumbnailHost(host)).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(isAllowlistedThumbnailHost("SCONTENT.CDNINSTAGRAM.COM")).toBe(true);
  });
});

describe("proxiedThumbUrl", () => {
  it("returns null for null / undefined / empty input", () => {
    expect(proxiedThumbUrl(null)).toBeNull();
    expect(proxiedThumbUrl(undefined)).toBeNull();
    expect(proxiedThumbUrl("")).toBeNull();
    expect(proxiedThumbUrl("   ")).toBeNull();
  });

  it("wraps a raw URL through the proxy endpoint with encoded url query", () => {
    const raw =
      "https://scontent.cdninstagram.com/v/t51.123/abc.jpg?_nc_ht=&_nc_oc=&ig_cache_key=foo";
    const wrapped = proxiedThumbUrl(raw);
    expect(wrapped).toBe(
      `/api/proxy/thumbnail?url=${encodeURIComponent(raw)}`,
    );
  });

  it("does not double-wrap an already-proxied URL", () => {
    const already = "/api/proxy/thumbnail?url=https%3A%2F%2Ffoo.com";
    expect(proxiedThumbUrl(already)).toBe(already);
  });
});

describe("selfHealingThumbUrl", () => {
  it("returns null when the row has no thumbnail", () => {
    expect(selfHealingThumbUrl("abc", "TREND_VIDEO", null)).toBeNull();
    expect(selfHealingThumbUrl("abc", "TREND_VIDEO", undefined)).toBeNull();
    expect(selfHealingThumbUrl("abc", "TREND_VIDEO", "")).toBeNull();
    expect(selfHealingThumbUrl("abc", "TREND_VIDEO", "   ")).toBeNull();
  });

  it("routes a TrendVideo thumbnail through the self-healing id-keyed proxy", () => {
    const raw =
      "https://scontent.cdninstagram.com/v/t51/expired.jpg?_nc_ht=foo";
    expect(selfHealingThumbUrl("trend-1", "TREND_VIDEO", raw)).toBe(
      "/api/thumbnail?id=trend-1&type=TREND_VIDEO",
    );
  });

  it("routes a PublicCreatorVideo thumbnail through the self-healing id-keyed proxy", () => {
    expect(
      selfHealingThumbUrl(
        "pcv-9",
        "PUBLIC_CREATOR_VIDEO",
        "https://media.rippleugc.com/x.jpg",
      ),
    ).toBe("/api/thumbnail?id=pcv-9&type=PUBLIC_CREATOR_VIDEO");
  });

  it("routes a PlatformPost thumbnail through the self-healing id-keyed proxy", () => {
    // A creator's published post — its (ephemeral, signed) IG/TikTok thumbnail
    // lives on PlatformPost.mediaUrl. Community Top-Videos + leaderboard + brand
    // Latest-Posts route it here so an expired CDN url self-heals instead of
    // 403'ing into a broken icon.
    expect(
      selfHealingThumbUrl(
        "pp-1",
        "PLATFORM_POST",
        "https://scontent.cdninstagram.com/v/t51/expired.jpg",
      ),
    ).toBe("/api/thumbnail?id=pp-1&type=PLATFORM_POST");
  });

  it("url-encodes the id segment", () => {
    expect(
      selfHealingThumbUrl("a/b c", "TREND_VIDEO", "https://x.cdninstagram.com/y.jpg"),
    ).toBe("/api/thumbnail?id=a%2Fb%20c&type=TREND_VIDEO");
  });
});
