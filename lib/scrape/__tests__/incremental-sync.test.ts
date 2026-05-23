/**
 * Tests for the incremental-sync cutoff helper. The helper is the single
 * source of truth for the rule "stop paginating once we hit a post that is
 * BOTH older than 30 days AND already in our DB" — both scrapers share
 * this so the conditions can't drift.
 */
import { describe, it, expect } from "vitest";
import {
  cutoffDateFor,
  DEFAULT_CUTOFF_DAYS,
  shouldStopAtPost,
} from "../incremental-sync";

const DAY = 24 * 60 * 60 * 1000;

describe("cutoffDateFor", () => {
  it("returns now - cutoffDays in UTC ms", () => {
    const now = new Date("2026-05-23T12:00:00.000Z");
    const cutoff = cutoffDateFor(30, now);
    expect(cutoff.getTime()).toBe(now.getTime() - 30 * DAY);
  });

  it("defaults to 30 days when no cutoffDays passed", () => {
    const now = new Date("2026-05-23T12:00:00.000Z");
    const cutoff = cutoffDateFor(undefined, now);
    expect(cutoff.getTime()).toBe(now.getTime() - DEFAULT_CUTOFF_DAYS * DAY);
  });
});

describe("shouldStopAtPost (cutoff predicate — true = skip the post)", () => {
  const now = new Date("2026-05-23T12:00:00.000Z");
  const cutoff = cutoffDateFor(30, now);

  it("returns true when post is BOTH > 30d old AND already known", () => {
    const postedAt = new Date(now.getTime() - 40 * DAY); // 40 days old
    const known = new Set(["abc"]);
    expect(shouldStopAtPost(postedAt, "abc", known, cutoff)).toBe(true);
  });

  it("returns false when post is < 30d old (even if already known)", () => {
    // A recent post might have updated likes/views — always rescrape.
    const postedAt = new Date(now.getTime() - 10 * DAY);
    const known = new Set(["abc"]);
    expect(shouldStopAtPost(postedAt, "abc", known, cutoff)).toBe(false);
  });

  it("returns false when post is > 30d old but UNKNOWN (backfill gap)", () => {
    // Unusual but real: gap in our sync. Must scrape AND keep walking.
    const postedAt = new Date(now.getTime() - 40 * DAY);
    const known = new Set<string>(); // nothing stored
    expect(shouldStopAtPost(postedAt, "missing", known, cutoff)).toBe(false);
  });

  it("returns false at the exact 30d boundary (treated as still recent)", () => {
    // Boundary is `t < cutoff.getTime()`. Exactly 30d ago is NOT < cutoff —
    // it equals it. We rescrape to be safe.
    const postedAt = new Date(now.getTime() - 30 * DAY);
    const known = new Set(["abc"]);
    expect(shouldStopAtPost(postedAt, "abc", known, cutoff)).toBe(false);
  });

  it("returns true at 30d + 1ms past the boundary when known", () => {
    const postedAt = new Date(now.getTime() - 30 * DAY - 1);
    const known = new Set(["abc"]);
    expect(shouldStopAtPost(postedAt, "abc", known, cutoff)).toBe(true);
  });

  it("returns false when knownPlatformPostIds is empty (first-ever sync)", () => {
    // Empty set ⇒ AND-known branch never fires ⇒ walker drains to maxPages.
    const postedAt = new Date(now.getTime() - 100 * DAY);
    const known = new Set<string>();
    expect(shouldStopAtPost(postedAt, "x", known, cutoff)).toBe(false);
  });

  it("does NOT stop on an invalid (NaN) date — over-scrape is safer than truncating on a bad parse", () => {
    const badDate = new Date("not-a-date");
    expect(Number.isNaN(badDate.getTime())).toBe(true);
    const known = new Set(["abc"]);
    expect(shouldStopAtPost(badDate, "abc", known, cutoff)).toBe(false);
  });
});
