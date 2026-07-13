/**
 * Unit tests for the Facebook PlatformPost id normalizer (item 1 — FB
 * PlatformPost id inconsistency). PFM's feed sometimes returns Facebook's
 * native composite Page-post id (`<pageId>_<postId>`) instead of the bare
 * Reel/video id we publish with and that lib/platform-display.ts's
 * getPlatformVideoUrl builds `facebook.com/reel/{id}` from directly.
 */
import { describe, it, expect } from "vitest";
import {
  normalizeFacebookPlatformPostId,
  legacyFacebookPlatformPostId,
} from "../normalize-facebook-post-id";

describe("normalizeFacebookPlatformPostId", () => {
  it("strips the account's own page id prefix from a composite id", () => {
    expect(
      normalizeFacebookPlatformPostId("123456789_987654321", "123456789"),
    ).toBe("987654321");
  });

  it("leaves an already-bare id unchanged", () => {
    expect(normalizeFacebookPlatformPostId("fb_vid_1", "123456789")).toBe(
      "fb_vid_1",
    );
  });

  it("leaves an id unchanged when it carries a DIFFERENT page's prefix", () => {
    // Defensive: never truncate an id based on someone else's page id —
    // only strip this account's own prefix.
    expect(
      normalizeFacebookPlatformPostId("999999999_987654321", "123456789"),
    ).toBe("999999999_987654321");
  });

  it("passes the id through unchanged when no page id is known", () => {
    expect(normalizeFacebookPlatformPostId("123456789_987654321", null)).toBe(
      "123456789_987654321",
    );
    expect(
      normalizeFacebookPlatformPostId("123456789_987654321", undefined),
    ).toBe("123456789_987654321");
  });

  it("does not strip when the id IS the page id with nothing after the underscore", () => {
    // "123456789_" with nothing trailing isn't a real composite post id —
    // stripping would produce an empty string, which is never a valid
    // platformPostId. Guard against ever writing "".
    expect(normalizeFacebookPlatformPostId("123456789_", "123456789")).toBe(
      "123456789_",
    );
  });

  it("does not false-positive when the page id merely appears as a substring", () => {
    // "123456789" (bare, no underscore) must not be mistaken for a
    // composite id just because it happens to equal the page id.
    expect(normalizeFacebookPlatformPostId("123456789", "123456789")).toBe(
      "123456789",
    );
  });
});

describe("legacyFacebookPlatformPostId", () => {
  it("builds the composite legacy form from a canonical bare id", () => {
    expect(legacyFacebookPlatformPostId("987654321", "123456789")).toBe(
      "123456789_987654321",
    );
  });

  it("returns null when there is no page id to prefix with", () => {
    expect(legacyFacebookPlatformPostId("987654321", null)).toBeNull();
    expect(legacyFacebookPlatformPostId("987654321", undefined)).toBeNull();
  });
});
