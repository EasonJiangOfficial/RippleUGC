/**
 * Tests for `isPlaceholderHandle` — the single source of truth for "this
 * username is an unresolved `ref:<platform>:<id>` synthetic placeholder
 * minted by `deriveCreatorUsername` (lib/posts/reference-from-url.ts), not a
 * real handle". Every downstream guard (deriveAutoIsPopular,
 * listPopularCreators, getPlatformProfileUrl, isValidTikTokUsername) routes
 * through this one function.
 */
import { describe, it, expect } from "vitest";
import {
  isPlaceholderHandle,
  PLACEHOLDER_HANDLE_PREFIX,
} from "@/lib/inspiration/placeholder-handle";

describe("isPlaceholderHandle", () => {
  it("exports the exact prefix deriveCreatorUsername mints", () => {
    expect(PLACEHOLDER_HANDLE_PREFIX).toBe("ref:");
  });

  it("is true for a ref: placeholder username", () => {
    expect(isPlaceholderHandle("ref:instagram:3917425314200894411")).toBe(true);
    expect(isPlaceholderHandle("ref:tiktok:7300000000000000001")).toBe(true);
    expect(isPlaceholderHandle("ref:youtube:dQw4w9WgXcQ")).toBe(true);
  });

  it("is case-insensitive on the prefix (production/test data includes REF:)", () => {
    expect(isPlaceholderHandle("REF:instagram:123")).toBe(true);
    expect(isPlaceholderHandle("Ref:instagram:123")).toBe(true);
  });

  it("trims surrounding whitespace before checking the prefix", () => {
    expect(isPlaceholderHandle("  ref:instagram:123  ")).toBe(true);
  });

  it("is false for a real handle", () => {
    expect(isPlaceholderHandle("eason.lifts")).toBe(false);
    expect(isPlaceholderHandle("writingwitheason")).toBe(false);
  });

  it("is false for null, undefined, and empty/blank strings", () => {
    expect(isPlaceholderHandle(null)).toBe(false);
    expect(isPlaceholderHandle(undefined)).toBe(false);
    expect(isPlaceholderHandle("")).toBe(false);
    expect(isPlaceholderHandle("   ")).toBe(false);
  });

  it("does not match a handle that merely contains 'ref:' mid-string", () => {
    expect(isPlaceholderHandle("prefer:ence")).toBe(false);
  });
});
