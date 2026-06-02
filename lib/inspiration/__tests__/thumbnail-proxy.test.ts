import { describe, it, expect } from "vitest";
import {
  isAllowlistedThumbnailHost,
  proxiedThumbUrl,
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
