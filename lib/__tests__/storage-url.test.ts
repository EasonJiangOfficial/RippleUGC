/**
 * lib/__tests__/storage-url.test.ts — the pure storage-URL module that decides
 * WHICH HOST every runtime read of our own stored media goes to.
 *
 * The point of this suite is the bucket lockdown: once the bucket stops
 * allowing anonymous `s3:GetObject`, a bare `<bucket>.s3.<region>.amazonaws.com`
 * URL 403s and only `media.rippleugc.com` (CloudFront + OAC) still answers. So
 * these tests assert EXACT emitted hosts, not "does not throw" — and several of
 * them exist specifically to fail if someone reintroduces a bare-bucket fetch.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  MEDIA_CDN_HOST,
  getMediaCdnOrigin,
  getPublicUrl,
  isBareBucketUrl,
  isDurableStorageHost,
  isMediaCdnHost,
  isS3StorageHost,
  normalizeStoredMediaUrl,
} from "@/lib/storage-url";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env.S3_BUCKET_NAME = "auto-ugc-test";
  process.env.AWS_REGION = "us-east-1";
  delete process.env.MEDIA_CDN_URL;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const CDN = "https://media.rippleugc.com";
const BARE = "https://auto-ugc-test.s3.us-east-1.amazonaws.com";

describe("getPublicUrl — host selection", () => {
  it("emits the CDN host when MEDIA_CDN_URL is set", () => {
    process.env.MEDIA_CDN_URL = CDN;
    expect(getPublicUrl("inspiration/a.jpg")).toBe(`${CDN}/inspiration/a.jpg`);
  });

  it("NEVER emits an amazonaws.com host while MEDIA_CDN_URL is set", () => {
    // REGRESSION GUARD. This is the whole point of the change: with the CDN
    // configured, no storage URL we hand out may reach the bare bucket, because
    // that host is about to stop answering anonymous reads.
    process.env.MEDIA_CDN_URL = CDN;
    for (const key of [
      "inspiration/example-videos/k.jpg",
      "thumbs/abc.jpg",
      "cmq30t3kh007ui804vdmjn2fb/video.mp4",
      "/leading-slash.mp4",
    ]) {
      const url = getPublicUrl(key);
      expect(new URL(url).hostname, `${key} leaked a bare-bucket host`).toBe(
        MEDIA_CDN_HOST,
      );
      expect(url).not.toContain("amazonaws.com");
    }
  });

  it("falls back to the bare bucket host only when MEDIA_CDN_URL is unset", () => {
    expect(getPublicUrl("thumbs/a.jpg")).toBe(`${BARE}/thumbs/a.jpg`);
  });

  it("treats a blank/whitespace MEDIA_CDN_URL as unset rather than emitting '/key'", () => {
    process.env.MEDIA_CDN_URL = "   ";
    expect(getPublicUrl("a.jpg")).toBe(`${BARE}/a.jpg`);
    expect(getMediaCdnOrigin()).toBeNull();
  });

  it("strips trailing slashes from MEDIA_CDN_URL and leading slashes from the key", () => {
    process.env.MEDIA_CDN_URL = `${CDN}///`;
    expect(getPublicUrl("///thumbs/a.jpg")).toBe(`${CDN}/thumbs/a.jpg`);
  });

  it("percent-encodes each path SEGMENT but keeps slashes literal", () => {
    process.env.MEDIA_CDN_URL = CDN;
    // Drive imports key objects by raw filename, e.g. "lowkey both??.mp4".
    expect(getPublicUrl("user/lowkey both??.mp4")).toBe(
      `${CDN}/user/lowkey%20both%3F%3F.mp4`,
    );
    // A percent-encoded segment is still a single segment — no host escape.
    expect(new URL(getPublicUrl("a/../../b.mp4")).hostname).toBe(MEDIA_CDN_HOST);
  });

  it("cannot be made to emit a foreign origin from a hostile key", () => {
    process.env.MEDIA_CDN_URL = CDN;
    for (const key of [
      "https://evil.example.com/x.mp4",
      "//evil.example.com/x.mp4",
      "..%2f..%2fevil",
    ]) {
      expect(new URL(getPublicUrl(key)).origin).toBe(CDN);
    }
  });

  it("throws when neither MEDIA_CDN_URL nor S3_BUCKET_NAME is configured", () => {
    delete process.env.S3_BUCKET_NAME;
    expect(() => getPublicUrl("a.jpg")).toThrow(/S3_BUCKET_NAME/);
  });

  it("does NOT need S3_BUCKET_NAME once MEDIA_CDN_URL is set", () => {
    delete process.env.S3_BUCKET_NAME;
    process.env.MEDIA_CDN_URL = CDN;
    expect(getPublicUrl("a.jpg")).toBe(`${CDN}/a.jpg`);
  });

  it("honours a non-default AWS_REGION in the fallback branch", () => {
    process.env.AWS_REGION = "eu-west-2";
    expect(getPublicUrl("a.jpg")).toBe(
      "https://auto-ugc-test.s3.eu-west-2.amazonaws.com/a.jpg",
    );
  });
});

describe("host predicates — the three durable-host guards now share these", () => {
  it("exact-matches the CDN host and rejects sub/suffix lookalikes", () => {
    expect(isMediaCdnHost("media.rippleugc.com")).toBe(true);
    expect(isMediaCdnHost("MEDIA.RIPPLEUGC.COM")).toBe(true);
    expect(isMediaCdnHost("cdn.media.rippleugc.com")).toBe(false);
    expect(isMediaCdnHost("media.rippleugc.com.evil.test")).toBe(false);
    expect(isMediaCdnHost("notmedia.rippleugc.com")).toBe(false);
  });

  it("accepts virtual-hosted and path-style S3 hosts", () => {
    expect(isS3StorageHost("auto-ugc-test.s3.us-east-1.amazonaws.com")).toBe(true);
    expect(isS3StorageHost("s3.amazonaws.com")).toBe(true);
    expect(isS3StorageHost("amazonaws.com")).toBe(true);
    expect(isS3StorageHost("amazonaws.com.evil.test")).toBe(false);
    expect(isS3StorageHost("notamazonaws.com")).toBe(false);
  });

  it("durable = CDN ∪ S3 (durability is about the OBJECT, not anonymous readability)", () => {
    expect(isDurableStorageHost("media.rippleugc.com")).toBe(true);
    expect(isDurableStorageHost("auto-ugc-test.s3.us-east-1.amazonaws.com")).toBe(true);
    expect(isDurableStorageHost("scontent.cdninstagram.com")).toBe(false);
  });
});

describe("isBareBucketUrl", () => {
  it("matches the virtual-hosted bucket URL getPublicUrl emits", () => {
    expect(isBareBucketUrl(`${BARE}/thumbs/a.jpg`)).toBe(true);
    expect(
      isBareBucketUrl("https://auto-ugc.s3.eu-west-2.amazonaws.com/a.jpg"),
    ).toBe(true);
    // Dash-form regional host.
    expect(isBareBucketUrl("https://b.s3-us-west-2.amazonaws.com/a.jpg")).toBe(true);
  });

  it("does NOT match the CDN, a foreign host, or garbage", () => {
    expect(isBareBucketUrl(`${CDN}/a.jpg`)).toBe(false);
    expect(isBareBucketUrl("https://scontent.cdninstagram.com/a.jpg")).toBe(false);
    expect(isBareBucketUrl("not a url")).toBe(false);
    expect(isBareBucketUrl(null)).toBe(false);
    expect(isBareBucketUrl(undefined)).toBe(false);
    expect(isBareBucketUrl("")).toBe(false);
  });

  it("does NOT match a PRESIGNED bucket URL", () => {
    // SigV4-authenticated: unaffected by removing public read, and host-swapping
    // it would strip the signature.
    expect(
      isBareBucketUrl(
        `${BARE}/a.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef`,
      ),
    ).toBe(false);
  });
});

describe("normalizeStoredMediaUrl — read-time repair of persisted bare-bucket rows", () => {
  it("host-swaps a bare-bucket URL onto the CDN, copying the path verbatim", () => {
    process.env.MEDIA_CDN_URL = CDN;
    expect(
      normalizeStoredMediaUrl(`${BARE}/inspiration/example-videos/k.jpg`),
    ).toBe(`${CDN}/inspiration/example-videos/k.jpg`);
  });

  it("preserves an already percent-encoded path exactly (no double-encoding)", () => {
    process.env.MEDIA_CDN_URL = CDN;
    expect(normalizeStoredMediaUrl(`${BARE}/u/lowkey%20both%3F%3F.mp4`)).toBe(
      `${CDN}/u/lowkey%20both%3F%3F.mp4`,
    );
  });

  it("leaves a URL that is already on the CDN untouched (idempotent)", () => {
    process.env.MEDIA_CDN_URL = CDN;
    const url = `${CDN}/thumbs/a.jpg`;
    expect(normalizeStoredMediaUrl(url)).toBe(url);
    expect(normalizeStoredMediaUrl(normalizeStoredMediaUrl(url))).toBe(url);
  });

  it("leaves foreign hosts untouched — it is not a general-purpose rewriter", () => {
    process.env.MEDIA_CDN_URL = CDN;
    for (const url of [
      "https://scontent.cdninstagram.com/a.jpg",
      "https://p16.tiktokcdn.com/a.jpg",
      "https://i.ytimg.com/vi/x/hq.jpg",
      "https://drive.google.com/uc?export=download&id=x",
    ]) {
      expect(normalizeStoredMediaUrl(url)).toBe(url);
    }
  });

  it("never strips a presigned signature", () => {
    process.env.MEDIA_CDN_URL = CDN;
    const signed = `${BARE}/a.mp4?X-Amz-Signature=deadbeef`;
    expect(normalizeStoredMediaUrl(signed)).toBe(signed);
  });

  it("NO-OPS when MEDIA_CDN_URL is unset instead of inventing a host", () => {
    const bare = `${BARE}/thumbs/a.jpg`;
    expect(normalizeStoredMediaUrl(bare)).toBe(bare);
  });

  it("returns null for null/empty/whitespace input", () => {
    process.env.MEDIA_CDN_URL = CDN;
    expect(normalizeStoredMediaUrl(null)).toBeNull();
    expect(normalizeStoredMediaUrl(undefined)).toBeNull();
    expect(normalizeStoredMediaUrl("")).toBeNull();
    expect(normalizeStoredMediaUrl("   ")).toBeNull();
  });

  it("round-trips whatever getPublicUrl emitted in the CDN-less environment", () => {
    // The exact production situation: a row was written by an environment with
    // no MEDIA_CDN_URL, and is now read by one that has it.
    const persisted = getPublicUrl("inspiration/example-videos/k.jpg");
    expect(persisted).toContain("amazonaws.com");
    process.env.MEDIA_CDN_URL = CDN;
    const repaired = normalizeStoredMediaUrl(persisted);
    expect(repaired).toBe(getPublicUrl("inspiration/example-videos/k.jpg"));
    expect(new URL(repaired!).hostname).toBe(MEDIA_CDN_HOST);
  });
});
