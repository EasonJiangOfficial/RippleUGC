/**
 * The WRITE-BOUNDARY half of the 2026-07-18 `MEDIA_CDN_URL` incident.
 *
 * A misconfigured `MEDIA_CDN_URL` made `getPublicUrl` emit
 * `[SENSITIVE]/inspiration/example-videos/<key>.jpg`. 1,018
 * `PublicCreatorVideo` rows were written with that as `thumbnailUrl` — and,
 * critically, ALSO stamped `thumbnailMirroredAt`. That stamp is what made the
 * corruption PERMANENT: every heal and re-mirror sweep read it as "this row is
 * already durable" and skipped the row forever. The only detection channel
 * left was a user screenshot, a week later.
 *
 * `lib/storage-url.ts` now refuses to emit such a value. These tests cover the
 * INDEPENDENT second gate — the documented single choke point for thumbnail
 * writes (`thumbnailMirrorFields` / `platformPostThumbnailFields`) — because
 * the URL a producer persists is not always ours: a non-durable mirror result
 * carries the PLATFORM's own URL straight through to the row.
 *
 * Two invariants:
 *   1. A value that is not a parseable absolute http(s) URL is NEVER written.
 *      `null` is stored instead — null keeps the row findable by the existing
 *      "never mirrored" sweep, whereas an unparseable string poisons it.
 *   2. The durability stamp CANNOT lie: `thumbnailMirroredAt` is set only
 *      alongside a genuinely valid, non-null URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// thumbnail-mirror imports @/lib/storage for its I/O helpers; the helpers
// under test here are pure, so stub the module rather than pull in the S3 SDK.
vi.mock("@/lib/storage", () => ({
  uploadBuffer: vi.fn(),
  getPublicUrl: vi.fn(),
}));

import {
  isPersistableMediaUrl,
  thumbnailMirrorFields,
  platformPostThumbnailFields,
  type ThumbnailMirrorResult,
} from "@/lib/inspiration/thumbnail-mirror";

/** Exactly what the corrupted production rows contained. */
const CORRUPT_URL = "[SENSITIVE]/inspiration/example-videos/abc123.jpg";

describe("isPersistableMediaUrl", () => {
  const cases: ReadonlyArray<[string, string | null | undefined, boolean]> = [
    ["the corrupted production value", CORRUPT_URL, false],
    ["a bare placeholder", "[SENSITIVE]", false],
    ["a relative path", "/inspiration/example-videos/abc.jpg", false],
    ["a scheme-less host+path", "media.rippleugc.com/a.jpg", false],
    ["a protocol-relative url", "//media.rippleugc.com/a.jpg", false],
    ["an empty string", "", false],
    ["whitespace only", "   ", false],
    ["null", null, false],
    ["undefined", undefined, false],
    ["a data: url", "data:image/png;base64,iVBORw0K", false],
    ["a file: url", "file:///tmp/a.jpg", false],
    ["a javascript: url", "javascript:alert(1)", false],
    ["a durable CDN url", "https://media.rippleugc.com/inspiration/a.jpg", true],
    ["a bucket url", "https://b.s3.us-east-1.amazonaws.com/inspiration/a.jpg", true],
    ["an expiring platform url", "https://scontent.cdninstagram.com/x.jpg?sig=1", true],
    ["an http url", "http://media.rippleugc.com/a.jpg", true],
    // Deliberately laxer than isValidMediaCdnOrigin: this validates a url we
    // were HANDED, not an origin an operator typed. Dotless test hosts stay
    // usable so existing suites (which use "https://cdn/x") keep working.
    ["a dotless host", "https://cdn/x", true],
  ];

  for (const [label, value, expected] of cases) {
    it(`${expected ? "accepts" : "rejects"} ${label}`, () => {
      expect(isPersistableMediaUrl(value)).toBe(expected);
    });
  }
});

describe("thumbnailMirrorFields / platformPostThumbnailFields — malformed URL refusal", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("REFUSES to write the corrupted value and stores null instead", () => {
    const result: ThumbnailMirrorResult = { url: CORRUPT_URL, durable: true };
    expect(thumbnailMirrorFields(result)).toEqual({
      thumbnailUrl: null,
      thumbnailMirroredAt: null,
    });
  });

  it("REFUSES to STAMP a malformed URL as durable (the stamp cannot lie)", () => {
    // The deepest failure of the incident: the row was stamped, so every
    // sweep considered it healthy and skipped it forever. A non-null stamp
    // here would re-create exactly that permanent invisibility.
    const fields = thumbnailMirrorFields({ url: CORRUPT_URL, durable: true });
    expect(fields.thumbnailMirroredAt).toBeNull();
  });

  it("logs a console.error identifying the column and the refused value", () => {
    thumbnailMirrorFields({ url: CORRUPT_URL, durable: true });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const message = String(errorSpy.mock.calls[0]?.[0]);
    expect(message).toContain("thumbnailUrl");
    expect(message).toContain("[SENSITIVE]");
    expect(message).toContain("MEDIA_CDN_URL");
  });

  it("applies the same refusal to PlatformPost's mediaUrl column", () => {
    expect(
      platformPostThumbnailFields({ url: CORRUPT_URL, durable: true }),
    ).toEqual({ mediaUrl: null, thumbnailMirroredAt: null });
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain("mediaUrl");
  });

  it("refuses relative and scheme-less values too, not just the placeholder", () => {
    for (const bad of [
      "/inspiration/a.jpg",
      "media.rippleugc.com/a.jpg",
      "   ",
      "data:image/png;base64,iVBORw0K",
    ]) {
      expect(thumbnailMirrorFields({ url: bad, durable: true })).toEqual({
        thumbnailUrl: null,
        thumbnailMirroredAt: null,
      });
      expect(platformPostThumbnailFields({ url: bad, durable: true })).toEqual({
        mediaUrl: null,
        thumbnailMirroredAt: null,
      });
    }
  });

  it("never stamps when the URL is null, even if the result claims durable", () => {
    // `durable: true, url: null` is incoherent, but a caller building a
    // result by hand (or a lookup miss) can produce it — and a stamp beside a
    // null url is the same lie in a different shape.
    expect(thumbnailMirrorFields({ url: null, durable: true })).toEqual({
      thumbnailUrl: null,
      thumbnailMirroredAt: null,
    });
    expect(platformPostThumbnailFields({ url: null, durable: true })).toEqual({
      mediaUrl: null,
      thumbnailMirroredAt: null,
    });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still writes a VALID url and stamps it when the mirror was durable", () => {
    // Anti-vacuity: the guard must not have broken the happy path.
    const url = "https://media.rippleugc.com/inspiration/example-videos/a.jpg";
    const fields = thumbnailMirrorFields({ url, durable: true });
    expect(fields.thumbnailUrl).toBe(url);
    expect(fields.thumbnailMirroredAt).toBeInstanceOf(Date);
    expect(platformPostThumbnailFields({ url, durable: true })).toMatchObject({
      mediaUrl: url,
    });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still writes a VALID expiring platform url with a NULL stamp", () => {
    // The best-effort contract is unchanged: a failed mirror persists the
    // original url so the tile renders until it expires, with a null stamp so
    // the never-mirrored sweep finds it.
    const url = "https://scontent.cdninstagram.com/expiring.jpg";
    expect(
      thumbnailMirrorFields({ url, durable: false, reason: "upstream-not-ok" }),
    ).toEqual({ thumbnailUrl: url, thumbnailMirroredAt: null });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("passes a null result through unchanged (the no-thumbnail case)", () => {
    expect(
      thumbnailMirrorFields({ url: null, durable: false, reason: "no-url" }),
    ).toEqual({ thumbnailUrl: null, thumbnailMirroredAt: null });
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
