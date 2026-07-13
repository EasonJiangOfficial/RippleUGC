/**
 * PR-B — pure Instagram shortcode<->pk (media id) transform tests.
 *
 * PFM's IG feed only exposes the post's URL (carrying the shortcode), never
 * the scrape pipeline's numeric pk directly. The transform is what lets a
 * PFM-sourced row dedupe against a pre-existing scraped row that used
 * whichever representation (pk from Looter2, shortcode from the single-video
 * URL-parse path) — see lib/scrape/pfm-preferred.ts's module doc comment.
 */
import { describe, it, expect } from "vitest";
import {
  igShortcodeToPk,
  igPkToShortcode,
  extractIgShortcodeFromUrl,
} from "@/lib/scrape/pfm-preferred";

describe("igShortcodeToPk / igPkToShortcode — round trip", () => {
  // Real (public) IG reel shortcode/pk pairs are hard to cite verbatim, so
  // these assert INTERNAL CONSISTENCY (encode then decode returns the
  // original) plus a couple of fixed known-good vectors from the
  // well-documented base64url IG media-id encoding.
  it("round-trips a realistic 19-digit pk through shortcode and back", () => {
    const pk = "3081234567891234567";
    const shortcode = igPkToShortcode(pk);
    expect(shortcode).not.toBeNull();
    expect(igShortcodeToPk(shortcode as string)).toBe(pk);
  });

  it("round-trips an 11-char shortcode through pk and back", () => {
    const shortcode = "DauKYFGEryw";
    const pk = igShortcodeToPk(shortcode);
    expect(pk).not.toBeNull();
    expect(igPkToShortcode(pk as string)).toBe(shortcode);
  });

  it("encodes pk '0' to the alphabet's first character", () => {
    expect(igPkToShortcode("0")).toBe("A");
  });

  it("decodes the alphabet's first character to pk '0'", () => {
    expect(igShortcodeToPk("A")).toBe("0");
  });

  it("handles a large 64-bit-range pk without precision loss", () => {
    // Near Number.MAX_SAFE_INTEGER territory and beyond — must use BigInt
    // internally or this silently corrupts (float rounding).
    const pk = "18446744073709551615"; // 2^64 - 1
    const shortcode = igPkToShortcode(pk);
    expect(shortcode).not.toBeNull();
    expect(igShortcodeToPk(shortcode as string)).toBe(pk);
  });

  it("MUTATION-SENSITIVE — different shortcodes decode to different pks", () => {
    // Guards against a transform that collapses distinct inputs (e.g. an
    // off-by-one alphabet index bug) — this is the exact defect class the
    // mutation smoke check (see refresh-public-creator-pfm-preferred.test.ts)
    // exercises directly.
    const a = igShortcodeToPk("DauKYFGEryw");
    const b = igShortcodeToPk("DauKYFGEryx");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a).not.toBe(b);
  });

  it("returns null for a shortcode containing an invalid character", () => {
    expect(igShortcodeToPk("has space")).toBeNull();
    expect(igShortcodeToPk("has!bang")).toBeNull();
  });

  it("returns null for igPkToShortcode given a non-numeric string", () => {
    expect(igPkToShortcode("not-a-number")).toBeNull();
    expect(igPkToShortcode("")).toBeNull();
  });

  it("returns null (never throws) for an empty shortcode", () => {
    expect(igShortcodeToPk("")).toBeNull();
  });
});

describe("extractIgShortcodeFromUrl", () => {
  it("extracts the shortcode from a /reel/ URL", () => {
    expect(
      extractIgShortcodeFromUrl("https://www.instagram.com/reel/DauKYFGEryw/"),
    ).toBe("DauKYFGEryw");
  });

  it("extracts the shortcode from a /p/ URL without a trailing slash", () => {
    expect(
      extractIgShortcodeFromUrl("https://www.instagram.com/p/DauKYFGEryw"),
    ).toBe("DauKYFGEryw");
  });

  it("extracts the shortcode from a /tv/ URL", () => {
    expect(
      extractIgShortcodeFromUrl("https://www.instagram.com/tv/DauKYFGEryw/"),
    ).toBe("DauKYFGEryw");
  });

  it("returns null for null/undefined input (never throws)", () => {
    expect(extractIgShortcodeFromUrl(null)).toBeNull();
    expect(extractIgShortcodeFromUrl(undefined)).toBeNull();
  });

  it("returns null for a non-URL string (never throws)", () => {
    expect(extractIgShortcodeFromUrl("not a url at all")).toBeNull();
  });

  it("returns null for a URL with no /p|reel|tv/ path segment", () => {
    expect(
      extractIgShortcodeFromUrl("https://www.instagram.com/someuser/"),
    ).toBeNull();
  });
});
