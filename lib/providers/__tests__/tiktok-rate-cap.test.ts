/**
 * Tests for isTikTokRateCapError — recognizing TikTok's transient 24h
 * active-creator cap so the retry path can surface actionable copy + a 429.
 */
import { describe, it, expect } from "vitest";
import {
  isTikTokRateCapError,
  TIKTOK_RATE_CAP_MESSAGE,
} from "@/lib/providers/post-for-me";

describe("isTikTokRateCapError", () => {
  it("matches the real PFM cap error string", () => {
    expect(
      isTikTokRateCapError(
        "POST_FOR_ME publish failed: Failed to post to TikTok (reached_active_user_cap)",
      ),
    ).toBe(true);
  });

  it("matches case-insensitively + spaced variants", () => {
    expect(isTikTokRateCapError("REACHED_ACTIVE_USER_CAP")).toBe(true);
    expect(isTikTokRateCapError("active user cap reached")).toBe(true);
  });

  it("does NOT match unrelated failures", () => {
    expect(isTikTokRateCapError("privacy_level_option_mismatch")).toBe(false);
    expect(isTikTokRateCapError("POST_FOR_ME_API_KEY is missing")).toBe(false);
    expect(isTikTokRateCapError("content rejected: spam")).toBe(false);
    expect(isTikTokRateCapError("")).toBe(false);
  });

  it("ships actionable user-facing copy (resets within 24h, not RippleUGC)", () => {
    expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/24 hours/i);
    expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/TikTok/);
  });
});
