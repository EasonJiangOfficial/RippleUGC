/**
 * Tests for isTikTokRateCapError — recognizing TikTok's `reached_active_user_cap`
 * so the retry path can surface HONEST copy + a 429.
 *
 * The copy assertions below are the regression guard for the 2026-08-15 defect:
 * the old message told creators the cap "resets within ~24 hours" and that they
 * "don't need to do anything". Both were false — the cap is an APP-WIDE limit on
 * how many DISTINCT creators may post through Ripple's TikTok client, lifted by
 * an audit / quota increase, not by waiting — and a creator watched the same
 * post fail three days running while being told that.
 */
import { describe, it, expect } from "vitest";
import {
  isTikTokRateCapError,
  TIKTOK_RATE_CAP_MESSAGE,
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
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

});

describe("TikTok cap user-facing copy", () => {
  it("the retrying message names the APP-WIDE cap and clears the creator of blame", () => {
    expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(
      /how many creators can post through Ripple/i,
    );
    expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(
      /nothing is wrong with your account or your video/i,
    );
    expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/Ripple has to raise the cap/i);
  });

  it("promises NO reset time and does not tell the creator to sit and wait", () => {
    for (const msg of [
      TIKTOK_RATE_CAP_MESSAGE,
      TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
    ]) {
      expect(msg).not.toMatch(/reset/i);
      expect(msg).not.toMatch(/you don't need to do anything/i);
      expect(msg).not.toMatch(/daily posting cap/i);
      expect(msg).not.toMatch(/try again later/i);
    }
  });

  it("the exhausted message is an honest terminal state — Ripple stopped, and Ripple must act", () => {
    expect(TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE).toMatch(
      /Ripple has stopped retrying/i,
    );
    expect(TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE).toMatch(
      /Ripple has to raise that cap with TikTok/i,
    );
    // It must NOT still claim a retry is coming.
    expect(TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE).not.toMatch(/keeps retrying/i);
  });
});
