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
 *
 * Tests for isTikTokRateCapError — recognizing TikTok's SHARED active-creator
 * cap (how many distinct creators may post through one API client in a rolling
 * 24-hour window) so the retry path can surface truthful copy + a 429, plus the
 * copy guard that keeps TIKTOK_RATE_CAP_MESSAGE from drifting back into the
 * "daily cap that resets, nothing for you to do" lie it shipped with.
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

  // The copy shipped to production for two weeks said this was a "daily
  // posting cap" that "resets within ~24 hours" and that the creator didn't
  // "need to do anything". All three claims are false: the cap is on how many
  // DISTINCT CREATORS may post through ONE API client in a rolling 24-hour
  // window, it is SHARED across every creator on our provider's TikTok client,
  // and it is lifted by an audit / quota increase — not by waiting. These
  // assertions pin the MEANING, not one banned phrase, so a future rewrite
  // cannot restore the falsehood by rewording it.
  describe("TIKTOK_RATE_CAP_MESSAGE", () => {
    it("never calls it a per-creator daily cap", () => {
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(/daily posting cap/i);
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(
        /daily\s+(posting\s+)?(cap|limit)/i,
      );
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(/(per|each|your)\s+day\b/i);
    });

    it("never promises the cap clears on a clock", () => {
      // No form of "reset" at all — every honest phrasing of this cap can be
      // written without the word, and every dishonest one needs it.
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(/reset/i);
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(
        /(clears?|frees? up|lifts?|expires?|available again|try again)\s+(within|in|after|once|tomorrow)/i,
      );
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(/wait\s+\d|~?\s*24\s*h(ou)?rs?\b/i);
    });

    it("never tells the creator there is nothing to do", () => {
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(
        /(don'?t|do not|no) need to (do anything|act)/i,
      );
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(/nothing (for )?you (need to |to )?do/i);
    });

    it("states the true mechanism: a shared creator cap Ripple must raise", () => {
      expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/TikTok/);
      // It is a cap on how many CREATORS share one app, in a 24-hour WINDOW.
      expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/creators/i);
      expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/24-hour window/i);
      // And Ripple, not the creator, is the one who has to act.
      expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/Ripple has to raise the cap/i);
    });

    it("carries no em dash", () => {
      expect(TIKTOK_RATE_CAP_MESSAGE).not.toMatch(/\u2014/);
    });
  });
});
