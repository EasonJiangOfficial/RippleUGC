/**
 * Unit tests for the viral-velocity gate (lib/inspiration/viral-velocity.ts).
 *
 * The gate fires ONLY when all three thresholds pass:
 *   (a) recency  — postedAt within VIRAL_RECENCY_DAYS
 *   (b) floor    — viewCount ≥ VIRAL_MIN_VIEWS
 *   (c) velocity — viewsPerHour ≥ VIRAL_MIN_VIEWS_PER_HOUR
 *
 * We inject `now` so the tests are deterministic and never flake on clock.
 */
import { describe, it, expect } from "vitest";
import {
  evaluateViralVelocity,
  isViralVelocity,
  envNumber,
  isScriptedTranscript,
  VIRAL_MIN_VIEWS,
  VIRAL_MIN_VIEWS_PER_HOUR,
  VIRAL_RECENCY_DAYS,
  MIN_HOURS_SINCE_POSTED,
  VIRAL_MIN_ENGAGEMENT_RATE,
  MIN_TRANSCRIPT_WORDS,
} from "../viral-velocity";

const NOW = new Date("2026-05-30T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function hoursAgo(h: number): Date {
  return new Date(NOW.getTime() - h * HOUR);
}
function daysAgo(d: number): Date {
  return new Date(NOW.getTime() - d * DAY);
}

describe("default constants are conservative", () => {
  it("uses the documented six-figure / 5k-per-hour / 14-day defaults", () => {
    expect(VIRAL_MIN_VIEWS).toBe(100_000);
    expect(VIRAL_MIN_VIEWS_PER_HOUR).toBe(5_000);
    expect(VIRAL_RECENCY_DAYS).toBe(14);
    expect(MIN_HOURS_SINCE_POSTED).toBe(1);
  });
});

describe("isViralVelocity — the happy path", () => {
  it("fires for a video that cleared 100k in well under a day", () => {
    // 500k views, posted 10h ago → 50k/h, 0.4d old: passes all three.
    const result = isViralVelocity(
      { viewCount: 500_000, postedAt: hoursAgo(10) },
      NOW,
    );
    expect(result).toBe(true);
  });
});

describe("velocity threshold (c) — just above / just below", () => {
  it("just ABOVE the velocity floor → viral", () => {
    // posted 18h ago. To beat 5k/h we need > 90k views; combined with the
    // 100k floor, 100k at 18h = 5,555/h > 5k → viral.
    const r = evaluateViralVelocity(
      { viewCount: 100_000, postedAt: hoursAgo(18) },
      NOW,
    );
    expect(r.viral).toBe(true);
    expect(r.viewsPerHour).toBeCloseTo(100_000 / 18, 1);
  });

  it("just BELOW the velocity floor → not viral (slow burn)", () => {
    // 120k views over 13 days ≈ 384/h: clears the floor + recency, fails
    // velocity. This is the canonical "old-ish hit that trickled up" reject.
    const r = evaluateViralVelocity(
      { viewCount: 120_000, postedAt: daysAgo(13) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("velocity floor");
  });

  it("exactly at the velocity floor → viral (>= is inclusive)", () => {
    // Choose hours so viewCount / hours == exactly 5_000, with viewCount above
    // the 100k floor. 200k / 40h = 5_000/h exactly, 40h < 14d.
    const r = evaluateViralVelocity(
      { viewCount: 200_000, postedAt: hoursAgo(40) },
      NOW,
    );
    expect(r.viewsPerHour).toBeCloseTo(5_000, 5);
    expect(r.viral).toBe(true);
  });
});

describe("absolute floor (b) — just above / just below", () => {
  it("just ABOVE the view floor (and fast) → viral", () => {
    const r = evaluateViralVelocity(
      { viewCount: VIRAL_MIN_VIEWS + 1, postedAt: hoursAgo(2) },
      NOW,
    );
    expect(r.viral).toBe(true);
  });

  it("just BELOW the view floor → not viral even if extremely fast", () => {
    // 99,999 views in 1h = ~100k/h velocity, but it never cleared the floor.
    const r = evaluateViralVelocity(
      { viewCount: VIRAL_MIN_VIEWS - 1, postedAt: hoursAgo(1) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("floor");
  });

  it("exactly at the view floor (and fast) → viral (>= inclusive)", () => {
    const r = evaluateViralVelocity(
      { viewCount: VIRAL_MIN_VIEWS, postedAt: hoursAgo(2) },
      NOW,
    );
    expect(r.viral).toBe(true);
  });
});

describe("recency (a) — just above / just below the window", () => {
  it("just INSIDE the recency window → viral", () => {
    // Posted 13.9d ago with huge views accumulated fast enough.
    // 13.9d ≈ 333.6h; need > 5k/h → > 1.67M views. Use 5M.
    const r = evaluateViralVelocity(
      { viewCount: 5_000_000, postedAt: daysAgo(13.9) },
      NOW,
    );
    expect(r.viral).toBe(true);
  });

  it("just OUTSIDE the recency window → not viral (old hit)", () => {
    // 14.1d old: fails recency regardless of views/velocity.
    const r = evaluateViralVelocity(
      { viewCount: 10_000_000, postedAt: daysAgo(14.1) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("recency");
  });

  it("old-but-high-views fails recency (explicit PR scenario)", () => {
    // A year-old evergreen hit with 50M views: clears floor + velocity-by-
    // accumulation, but is NOT a *new* format → rejected on recency.
    const r = evaluateViralVelocity(
      { viewCount: 50_000_000, postedAt: daysAgo(365) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("recency");
  });

  it("brand-new-low-views fails the floor (explicit PR scenario)", () => {
    // Posted 30 minutes ago with 5k views: new + fast-ish, but nowhere near
    // the six-figure floor → rejected.
    const r = evaluateViralVelocity(
      { viewCount: 5_000, postedAt: new Date(NOW.getTime() - 30 * 60 * 1000) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("floor");
  });
});

describe("edge cases — timestamps and hours", () => {
  it("null postedAt → not viral", () => {
    const r = evaluateViralVelocity(
      { viewCount: 1_000_000, postedAt: null },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("postedAt");
  });

  it("undefined postedAt → not viral", () => {
    const r = evaluateViralVelocity(
      { viewCount: 1_000_000, postedAt: undefined },
      NOW,
    );
    expect(r.viral).toBe(false);
  });

  it("invalid Date postedAt → not viral", () => {
    const r = evaluateViralVelocity(
      { viewCount: 1_000_000, postedAt: new Date("not-a-date") },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("invalid");
  });

  it("future-dated postedAt → not viral", () => {
    const r = evaluateViralVelocity(
      { viewCount: 1_000_000, postedAt: hoursAgo(-5) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("future");
  });

  it("posted 'now' (0h) floors the denominator at MIN_HOURS_SINCE_POSTED", () => {
    // 600k views posted exactly now: ageMs=0 → hoursSincePosted floored to 1,
    // velocity = 600k/h. The floor PREVENTS a divide-by-zero / Infinity.
    const r = evaluateViralVelocity(
      { viewCount: 600_000, postedAt: NOW },
      NOW,
    );
    expect(r.hoursSincePosted).toBe(MIN_HOURS_SINCE_POSTED);
    expect(Number.isFinite(r.viewsPerHour)).toBe(true);
    expect(r.viewsPerHour).toBe(600_000 / MIN_HOURS_SINCE_POSTED);
    expect(r.viral).toBe(true);
  });

  it("sub-floor age (30 min) still uses MIN_HOURS_SINCE_POSTED denominator", () => {
    const r = evaluateViralVelocity(
      { viewCount: 200_000, postedAt: new Date(NOW.getTime() - 30 * 60 * 1000) },
      NOW,
    );
    // 30 min < MIN_HOURS → denominator floored to 1h, not 0.5h.
    expect(r.hoursSincePosted).toBe(MIN_HOURS_SINCE_POSTED);
    expect(r.viewsPerHour).toBe(200_000 / MIN_HOURS_SINCE_POSTED);
  });

  it("non-finite / negative viewCount is treated as 0 → fails floor", () => {
    expect(
      evaluateViralVelocity({ viewCount: NaN, postedAt: hoursAgo(1) }, NOW)
        .viral,
    ).toBe(false);
    expect(
      evaluateViralVelocity({ viewCount: -500, postedAt: hoursAgo(1) }, NOW)
        .viral,
    ).toBe(false);
  });

  it("Infinity viewCount is treated as 0 → fails floor (no Infinity velocity)", () => {
    const r = evaluateViralVelocity(
      { viewCount: Infinity, postedAt: hoursAgo(1) },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("floor");
    expect(Number.isFinite(r.viewsPerHour)).toBe(true);
    expect(r.viewsPerHour).toBe(0);
  });
});

describe("engagement sanity gate (d)", () => {
  it("default floor is the documented 0.2%", () => {
    expect(VIRAL_MIN_ENGAGEMENT_RATE).toBe(0.002);
  });

  it("rejects view-only inflation: high views, near-zero engagement", () => {
    // 1M views in <1d but only 100 likes + 0 comments = 0.01% → looks bought.
    const r = evaluateViralVelocity(
      {
        viewCount: 1_000_000,
        postedAt: hoursAgo(5),
        likeCount: 100,
        commentCount: 0,
      },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("engagement");
    expect(r.engagementRate).toBeCloseTo(0.0001, 6);
  });

  it("passes when engagement clears the floor", () => {
    // 500k views, 25k likes + 5k comments = 6% → genuine virality.
    const r = evaluateViralVelocity(
      {
        viewCount: 500_000,
        postedAt: hoursAgo(6),
        likeCount: 25_000,
        commentCount: 5_000,
      },
      NOW,
    );
    expect(r.viral).toBe(true);
    expect(r.engagementRate).toBeCloseTo(0.06, 6);
  });

  it("SKIPS the gate when engagement data is absent (0/0) → not a false negative", () => {
    // Otherwise-viral video with NO engagement data populated: must still fire.
    const r = evaluateViralVelocity(
      {
        viewCount: 500_000,
        postedAt: hoursAgo(6),
        likeCount: 0,
        commentCount: 0,
      },
      NOW,
    );
    expect(r.viral).toBe(true);
    expect(r.engagementRate).toBeUndefined();
    expect(r.reason).toContain("engagement unknown");
  });

  it("SKIPS the gate when engagement fields are missing/null/NaN", () => {
    for (const eng of [
      {},
      { likeCount: null, commentCount: null },
      { likeCount: NaN, commentCount: NaN },
      { likeCount: -5, commentCount: -5 },
    ]) {
      const r = evaluateViralVelocity(
        { viewCount: 500_000, postedAt: hoursAgo(6), ...eng },
        NOW,
      );
      expect(r.viral).toBe(true);
      expect(r.engagementRate).toBeUndefined();
    }
  });

  it("a single populated count is enough to apply the gate", () => {
    // commentCount unknown, but likeCount present and far below floor → reject.
    const r = evaluateViralVelocity(
      {
        viewCount: 1_000_000,
        postedAt: hoursAgo(5),
        likeCount: 500, // 0.05% < 0.2%
      },
      NOW,
    );
    expect(r.viral).toBe(false);
    expect(r.reason).toContain("engagement");
  });
});

describe("envNumber — parsing rules (NaN/Infinity/negative/zero/empty → fallback)", () => {
  const KEY = "FORMAT_VIRAL_TEST_ONLY_KEY";
  const reset = () => {
    delete process.env[KEY];
  };

  it("returns the fallback when the var is unset", () => {
    reset();
    expect(envNumber(KEY, 42)).toBe(42);
  });

  it("parses a valid positive number", () => {
    process.env[KEY] = "5000";
    expect(envNumber(KEY, 42)).toBe(5000);
    reset();
  });

  it("falls back for non-numeric, NaN, Infinity, negative, and zero", () => {
    for (const bad of ["abc", "NaN", "Infinity", "-Infinity", "-5", "0", ""]) {
      process.env[KEY] = bad;
      expect(envNumber(KEY, 42)).toBe(42);
    }
    reset();
  });
});

describe("isScriptedTranscript — talking-head vs skit gate", () => {
  const longScript =
    "Here is the one thing nobody tells you about this trick — I tested it every single day for a month and the results completely changed my routine.";

  it("default minimum is the documented 20 words", () => {
    expect(MIN_TRANSCRIPT_WORDS).toBe(20);
  });

  it("rejects null / undefined / empty / whitespace (a skit)", () => {
    expect(isScriptedTranscript(null)).toBe(false);
    expect(isScriptedTranscript(undefined)).toBe(false);
    expect(isScriptedTranscript("")).toBe(false);
    expect(isScriptedTranscript("    \n\t  ")).toBe(false);
  });

  it("rejects a few stray words (below the minimum length)", () => {
    expect(isScriptedTranscript("protein hack")).toBe(false);
    expect(isScriptedTranscript("protein hack let's go")).toBe(false);
  });

  it("accepts a real scripted transcript (a sentence or two)", () => {
    expect(isScriptedTranscript(longScript)).toBe(true);
  });

  it("honors the word-count boundary (exactly minWords passes; one fewer fails)", () => {
    const nineteen = Array.from({ length: 19 }, (_, i) => `w${i}`).join(" ");
    const twenty = Array.from({ length: 20 }, (_, i) => `w${i}`).join(" ");
    expect(isScriptedTranscript(nineteen)).toBe(false);
    expect(isScriptedTranscript(twenty)).toBe(true);
  });

  it("collapses irregular whitespace when counting words", () => {
    expect(isScriptedTranscript("one   two\n\nthree", 3)).toBe(true);
    expect(isScriptedTranscript("one   two", 3)).toBe(false);
  });

  it("respects a custom minWords argument", () => {
    expect(isScriptedTranscript("a b c d e", 5)).toBe(true);
    expect(isScriptedTranscript("a b c d e", 6)).toBe(false);
  });
});
