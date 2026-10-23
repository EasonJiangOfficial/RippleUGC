/**
 * The ROW-LEVEL "Views final" tag (creator's Posted Videos gallery).
 *
 * The tag exists because the page-level DealViewWindowBanner says only that
 * SOME video on the deal is affected, never which one. These tests pin the
 * two halves to ONE predicate and ONE resolved window, so a row and the
 * banner can never contradict each other on the same data.
 *
 * Frozen state is DERIVED here, never read from PlatformPost.viewsFrozen —
 * that column is stamped only when a sync path runs, so an unstamped post
 * past its window would otherwise render as still-counting.
 */
import { describe, expect, it } from "vitest";
import {
  isRowViewsFrozen,
  shouldShowDealViewWindowBanner,
} from "@/lib/campaigns/deal-view-window";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";

const NOW = new Date("2026-08-24T12:00:00.000Z");
/** Aug 10 12:00 → Aug 24 12:00 is exactly 14 full days: the boundary day. */
const BOUNDARY = "2026-08-10T12:00:00.000Z";
const INSIDE = "2026-08-22T12:00:00.000Z"; // 2 days old
const OUTSIDE = "2026-07-01T12:00:00.000Z"; // 54 days old

describe("isRowViewsFrozen", () => {
  it("shows no tag for a post still inside its window", () => {
    expect(isRowViewsFrozen(INSIDE, 14, NOW)).toBe(false);
  });

  it("shows the tag for a post outside its window", () => {
    expect(isRowViewsFrozen(OUTSIDE, 14, NOW)).toBe(true);
  });

  it("is inclusive on the exact boundary day: 14 days old is NOT frozen", () => {
    // The sync paths stamp on `days > freezeDays`, so day 14 of a 14-day
    // window still counts. Day 15 does not.
    expect(isRowViewsFrozen(BOUNDARY, 14, NOW)).toBe(false);
    expect(isRowViewsFrozen("2026-08-09T12:00:00.000Z", 14, NOW)).toBe(true);
  });

  it("honours a deal's explicit viewFreezeDays over the site default", () => {
    const deal = resolveViewFreezeDays(7, 30);
    expect(deal).toBe(7);
    // Frozen under the deal's 7-day override, still live under the site's 30.
    expect(isRowViewsFrozen(BOUNDARY, deal, NOW)).toBe(true);
    expect(isRowViewsFrozen(BOUNDARY, resolveViewFreezeDays(null, 30), NOW)).toBe(
      false,
    );
  });

  it("inherits the site setting when the deal's value is null", () => {
    expect(resolveViewFreezeDays(null, 30)).toBe(30);
    expect(isRowViewsFrozen(OUTSIDE, resolveViewFreezeDays(null, 30), NOW)).toBe(
      true,
    );
    // Neither set falls back to the 14-day default.
    expect(resolveViewFreezeDays(null, null)).toBe(DEFAULT_VIEW_FREEZE_DAYS);
  });

  it("renders no tag and does not throw for a post with no postedAt", () => {
    expect(isRowViewsFrozen(null, 14, NOW)).toBe(false);
    expect(isRowViewsFrozen(undefined, 14, NOW)).toBe(false);
    expect(isRowViewsFrozen("not-a-date", 14, NOW)).toBe(false);
  });

  it("renders no tag when the host has not resolved a window yet", () => {
    // The deal page passes null until GET /videos answers — a row must not
    // guess a window and claim a number is final.
    expect(isRowViewsFrozen(OUTSIDE, null, NOW)).toBe(false);
    expect(isRowViewsFrozen(OUTSIDE, undefined, NOW)).toBe(false);
  });
});

describe("the row tag agrees with the deal banner on the same data", () => {
  const dealCreatedAt = "2026-06-01T00:00:00.000Z";

  it("banner is shown exactly when at least one row is tagged", () => {
    for (const freezeDays of [7, 14, 30]) {
      for (const posts of [
        [INSIDE],
        [OUTSIDE],
        [INSIDE, OUTSIDE],
        [BOUNDARY],
        [],
      ]) {
        const anyRowTagged = posts.some((p) =>
          isRowViewsFrozen(p, freezeDays, NOW),
        );
        const banner = shouldShowDealViewWindowBanner({
          posts: posts.map((postedAt) => ({ postedAt })),
          dealCreatedAt,
          freezeDays,
          now: NOW,
        });
        // Every post here was made AFTER the deal, so the banner's only other
        // trigger (a pre-deal post) is out of play and the two must match.
        expect(banner).toBe(anyRowTagged);
      }
    }
  });

  it("a pre-deal post raises the banner without tagging a still-counting row", () => {
    // The banner is deliberately BROADER: it also covers earnings drift on
    // videos that predate the deal. Such a row is still counting, so it gets
    // no "Views final" tag — that is agreement, not contradiction.
    const preDeal = "2026-05-01T00:00:00.000Z";
    expect(isRowViewsFrozen(preDeal, 365, NOW)).toBe(false);
    expect(
      shouldShowDealViewWindowBanner({
        posts: [{ postedAt: preDeal }],
        dealCreatedAt,
        freezeDays: 365,
        now: NOW,
      }),
    ).toBe(true);
  });
});
