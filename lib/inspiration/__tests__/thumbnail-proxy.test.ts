import { describe, it, expect } from "vitest";
import {
  isAllowlistedThumbnailHost,
  isDirectServableThumbnailUrl,
  proxiedThumbUrl,
  selfHealingThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";
import { isDurableThumbnailUrl } from "@/lib/inspiration/thumbnail-mirror";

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

  it("routes an EPHEMERAL PublicCreatorVideo thumbnail through the self-healing id-keyed proxy", () => {
    expect(
      selfHealingThumbUrl(
        "pcv-9",
        "PUBLIC_CREATOR_VIDEO",
        "https://scontent.cdninstagram.com/v/t51/signed.jpg?_nc_ht=foo",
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

/**
 * The perf fix: a row already mirrored to our own CDN has nothing left to heal,
 * so it must NOT pay a serverless invocation (session lookup + Redis rate-limit
 * EVAL + Prisma findUnique + byte re-streaming) just to hand back the image the
 * CDN would have served directly.
 */
describe("selfHealingThumbUrl — durable rows bypass the proxy", () => {
  it("returns an already-durable media.rippleugc.com URL verbatim, producing NO /api/thumbnail path", () => {
    const durable = "https://media.rippleugc.com/inspiration/example-videos/pcv-9.jpg";
    const out = selfHealingThumbUrl("pcv-9", "PUBLIC_CREATOR_VIDEO", durable);
    expect(out).toBe(durable);
    // The whole point: no serverless round trip is generated.
    expect(out).not.toContain("/api/thumbnail");
    expect(out).not.toContain("/api/");
  });

  it("bypasses for every source type, not just PUBLIC_CREATOR_VIDEO", () => {
    const durable = "https://media.rippleugc.com/inspiration/example-videos/x.jpg";
    for (const type of [
      "TREND_VIDEO",
      "PUBLIC_CREATOR_VIDEO",
      "TRENDING_FORMAT_EXAMPLE",
      "PLATFORM_POST",
    ] as const) {
      const out = selfHealingThumbUrl("id-1", type, durable);
      expect(out).toBe(durable);
      expect(out).not.toContain("/api/thumbnail");
    }
  });

  it("trims surrounding whitespace before serving a durable URL directly", () => {
    const durable = "https://media.rippleugc.com/a.jpg";
    expect(selfHealingThumbUrl("i", "TREND_VIDEO", `  ${durable}  `)).toBe(durable);
  });

  it("still proxies EPHEMERAL platform CDN URLs so they can self-heal", () => {
    for (const raw of [
      "https://scontent.cdninstagram.com/v/t51/expired.jpg?_nc_ht=x",
      "https://p16-sign.tiktokcdn-us.com/obj/abc~tplv.jpeg?x-expires=1",
      "https://v.muscdn.com/thumb.jpg",
    ]) {
      const out = selfHealingThumbUrl("id-1", "TREND_VIDEO", raw);
      expect(out).toBe("/api/thumbnail?id=id-1&type=TREND_VIDEO");
    }
  });

  it("still proxies a raw S3 host: durable, but NOT browser-trusted", () => {
    // *.amazonaws.com is durable per isDurableThumbnailUrl, but it is
    // deliberately absent from THUMBNAIL_HOST_ALLOWLIST, so it must keep the
    // healing path rather than being handed to the browser directly.
    //
    // CORRECTED 2026-07-26: this comment used to assert that "in production the
    // bucket sits behind CloudFront OAC with public access blocked". That is
    // NOT true. The bucket policy still carries an unconditional
    // `Allow s3:GetObject` to `Principal: "*"`, and an anonymous HEAD on the
    // bare-bucket host answered HTTP 200 when re-verified on 2026-07-26.
    // Removing that grant is the tail end of #56 and is gated on the persisted
    // bare-bucket URLs being rewritten first
    // (`scripts/rewrite-bare-s3-urls-to-cdn.ts`). The assertions below are
    // unchanged and still correct — only the stated REASON was wrong. Do not
    // "simplify" this back into claiming the bucket is already private.
    const s3 = "https://ripple-media.s3.us-east-1.amazonaws.com/inspiration/a.jpg";
    expect(isDurableThumbnailUrl(s3)).toBe(true);
    expect(isDirectServableThumbnailUrl(s3)).toBe(false);
    expect(selfHealingThumbUrl("id-1", "TREND_VIDEO", s3)).toBe(
      "/api/thumbnail?id=id-1&type=TREND_VIDEO",
    );
  });

  it("does not bypass over plaintext http (mixed content)", () => {
    const insecure = "http://media.rippleugc.com/a.jpg";
    expect(isDirectServableThumbnailUrl(insecure)).toBe(false);
    expect(selfHealingThumbUrl("id-1", "TREND_VIDEO", insecure)).toBe(
      "/api/thumbnail?id=id-1&type=TREND_VIDEO",
    );
  });

  it("handles null / empty / malformed URLs without bypassing", () => {
    expect(selfHealingThumbUrl("i", "TREND_VIDEO", null)).toBeNull();
    expect(selfHealingThumbUrl("i", "TREND_VIDEO", undefined)).toBeNull();
    expect(selfHealingThumbUrl("i", "TREND_VIDEO", "   ")).toBeNull();
    for (const bad of [
      "not a url",
      "/relative/path.jpg",
      "media.rippleugc.com/a.jpg", // no scheme — not absolute
      "javascript:alert(1)",
      "data:image/gif;base64,R0lGOD",
    ]) {
      expect(isDirectServableThumbnailUrl(bad)).toBe(false);
      expect(selfHealingThumbUrl("i", "TREND_VIDEO", bad)).toBe(
        "/api/thumbnail?id=i&type=TREND_VIDEO",
      );
    }
  });
});

describe("isDirectServableThumbnailUrl — parity with the mirror's durability check", () => {
  // thumbnail-proxy.ts re-implements the durable-host list rather than importing
  // isDurableThumbnailUrl, because that module pulls in @/lib/storage (the AWS
  // SDK) and this one is imported by "use client" components. This test is what
  // keeps the two from drifting — it CAN import the real thing, since tests are
  // not bundled for the browser.
  it("never direct-serves a URL the mirror does not consider durable (soundness)", () => {
    const corpus = [
      "https://media.rippleugc.com/a.jpg",
      "https://cdn.media.rippleugc.com/a.jpg",
      "https://ripple.s3.us-east-1.amazonaws.com/a.jpg",
      "https://s3.amazonaws.com/bucket/a.jpg",
      "https://scontent.cdninstagram.com/a.jpg",
      "https://p16.tiktokcdn.com/a.jpg",
      "https://project.supabase.co/storage/v1/object/public/a.jpg",
      "https://evil.example.com/a.jpg",
      "https://rippleugc.com.evil.example/a.jpg",
      "not a url",
      "",
    ];
    for (const url of corpus) {
      if (isDirectServableThumbnailUrl(url)) {
        expect(
          isDurableThumbnailUrl(url),
          `${url} is direct-served but not durable`,
        ).toBe(true);
      }
    }
  });

  it("direct-serves the production CDN host that getPublicUrl emits", () => {
    const emitted = "https://media.rippleugc.com/inspiration/example-videos/k.jpg";
    expect(isDurableThumbnailUrl(emitted)).toBe(true);
    expect(isAllowlistedThumbnailHost("media.rippleugc.com")).toBe(true);
    expect(isDirectServableThumbnailUrl(emitted)).toBe(true);
  });

  it("rejects a lookalike host that merely SUFFIXES a trusted domain", () => {
    expect(
      isDirectServableThumbnailUrl("https://media.rippleugc.com.evil.test/a.jpg"),
    ).toBe(false);
    expect(
      isDirectServableThumbnailUrl("https://notmedia.rippleugc.com/a.jpg"),
    ).toBe(false);
    // A SUBDOMAIN of the CDN host is not something getPublicUrl emits, and the
    // mirror does not treat it as durable — so it must keep the healing path
    // even though `.rippleugc.com` is allowlisted for the byte proxy.
    expect(
      isDirectServableThumbnailUrl("https://cdn.media.rippleugc.com/a.jpg"),
    ).toBe(false);
  });
});
