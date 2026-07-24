/**
 * Validity matrix for TikTok usernames — see lib/scrape/tiktok-username.ts's
 * module doc for why this guard exists (junk PublicCreator rows burning
 * every scrape strategy for a guaranteed failure).
 */
import { describe, it, expect } from "vitest";
import {
  isValidTikTokUsername,
  INVALID_TIKTOK_USERNAME_ERROR,
} from "@/lib/scrape/tiktok-username";

describe("isValidTikTokUsername", () => {
  it.each([
    "cartdabart",
    "user_name",
    "user.name",
    "UserName123",
    "a",
    "a".repeat(24), // exactly at the length ceiling
    "1234567890",
    "___",
  ])("accepts a real-shaped handle: %s", (username) => {
    expect(isValidTikTokUsername(username)).toBe(true);
  });

  it.each([
    ["Ryan Vee", "contains a space (leaked display name)"],
    ["Maria :)", "contains a space and punctuation"],
    ["ref:tiktok:1234567890123456789", "ref: placeholder prefix"],
    ["REF:tiktok:123", "ref: prefix is case-insensitive"],
    ["", "empty string"],
    ["   ", "whitespace only"],
    ["a".repeat(25), "over the 24-char length ceiling"],
    ["user@name", "contains @"],
    ["user#name", "contains #"],
    ["user/name", "contains a slash"],
    ["ha ha", "contains a space, otherwise plausible"],
  ])("rejects %s (%s)", (username) => {
    expect(isValidTikTokUsername(username)).toBe(false);
  });

  it("trims surrounding whitespace before validating", () => {
    expect(isValidTikTokUsername("  cartdabart  ")).toBe(true);
    expect(isValidTikTokUsername("  ")).toBe(false);
  });

  it("exports the exact scrapeError text used for invalid usernames", () => {
    expect(INVALID_TIKTOK_USERNAME_ERROR).toBe(
      "invalid TikTok username — needs correction",
    );
  });
});
