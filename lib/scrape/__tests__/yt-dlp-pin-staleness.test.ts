/**
 * Tests for the yt-dlp pin-staleness decision (inspiration-fix FIX 1's pure
 * core — coverage round: this module shipped with zero tests despite its own
 * docstring claiming "unit-testable in isolation").
 *
 * Scope note on "warn once": `assessYtDlpPinStaleness` is a PURE decision —
 * it has no dedup/once-per-day state of its own. The "warn once" behavior
 * downstream (worker/scrape.ts calling `recordAlert`, fingerprint-deduped on
 * source+code+entityId) is covered by lib/alerts/__tests__/record.test.ts.
 * What THIS module owes "once" semantics is DETERMINISM: the same
 * (version, now, threshold) must always assess identically, so a caller that
 * re-evaluates on every boot/daily-tick (as worker/scrape.ts does) never
 * flip-flops. That determinism is asserted explicitly below.
 */
import { describe, it, expect } from "vitest";
import {
  assessYtDlpPinStaleness,
  ytDlpPinReleaseDate,
  YT_DLP_PIN_STALE_AFTER_DAYS,
  type YtDlpPinStaleness,
} from "@/lib/scrape/yt-dlp-pin-staleness";

const at = (iso: string) => new Date(iso);

describe("assessYtDlpPinStaleness — fresh pin, no warn", () => {
  it("is NOT stale the exact moment of release (ageDays 0)", () => {
    const r = assessYtDlpPinStaleness("2026.07.04", at("2026-07-04T00:00:00Z"));
    expect(r).toEqual<YtDlpPinStaleness>({ ageDays: 0, stale: false });
  });

  it("is NOT stale a few days after release, well under the threshold", () => {
    const r = assessYtDlpPinStaleness("2026.07.04", at("2026-07-10T00:00:00Z"));
    expect(r).toEqual<YtDlpPinStaleness>({ ageDays: 6, stale: false });
  });

  it("never reports a negative age even if `now` is (clock skew) BEFORE the release date", () => {
    const r = assessYtDlpPinStaleness("2026.07.10", at("2026-07-04T00:00:00Z"));
    expect(r.ageDays).toBe(0);
    expect(r.stale).toBe(false);
  });
});

describe("assessYtDlpPinStaleness — stale past threshold, warn", () => {
  it(`IS stale once strictly older than the ${YT_DLP_PIN_STALE_AFTER_DAYS}-day threshold`, () => {
    const r = assessYtDlpPinStaleness(
      "2026.06.01",
      at(`2026-07-02T00:00:00Z`), // 31 days later
    );
    expect(r).toEqual<YtDlpPinStaleness>({ ageDays: 31, stale: true });
  });

  it("respects a CUSTOM threshold override (not hard-coded to the default)", () => {
    // 10 days old, custom threshold 5 → stale even though it's far under the
    // module default of 30.
    const r = assessYtDlpPinStaleness("2026.07.01", at("2026-07-11T00:00:00Z"), 5);
    expect(r).toEqual<YtDlpPinStaleness>({ ageDays: 10, stale: true });
  });
});

describe("assessYtDlpPinStaleness — boundary date (exactly at the threshold)", () => {
  it(`is NOT stale at EXACTLY ${YT_DLP_PIN_STALE_AFTER_DAYS} days old (strictly-greater-than semantics)`, () => {
    const r = assessYtDlpPinStaleness(
      "2026.06.04",
      at("2026-07-04T00:00:00Z"), // exactly 30 days later
    );
    expect(r).toEqual<YtDlpPinStaleness>({
      ageDays: YT_DLP_PIN_STALE_AFTER_DAYS,
      stale: false,
    });
  });

  it(`flips to stale at exactly ${YT_DLP_PIN_STALE_AFTER_DAYS + 1} days old — the very next day`, () => {
    const r = assessYtDlpPinStaleness(
      "2026.06.04",
      at("2026-07-05T00:00:00Z"), // 31 days later
    );
    expect(r).toEqual<YtDlpPinStaleness>({
      ageDays: YT_DLP_PIN_STALE_AFTER_DAYS + 1,
      stale: true,
    });
  });

  it("MUTATION SMOKE: a boundary check using >= instead of > would flip the exactly-30-days case to stale", () => {
    // Documents the exact mutation this pair of tests catches: `ageDays > threshold`
    // reverted to `ageDays >= threshold` would make the 30-day-exact case above stale.
    const exact = assessYtDlpPinStaleness(
      "2026.06.04",
      at("2026-07-04T00:00:00Z"),
    );
    expect(exact.stale).toBe(false);
  });

  it("honors sub-day precision within the boundary day (23h59m short of 31 days is still 30 whole days)", () => {
    const r = assessYtDlpPinStaleness(
      "2026.06.04",
      at("2026-07-04T23:59:59Z"), // 30 days + 23:59:59
    );
    expect(r.ageDays).toBe(30);
    expect(r.stale).toBe(false);
  });
});

describe("assessYtDlpPinStaleness — malformed / missing pin handled without throw", () => {
  const now = at("2026-07-21T00:00:00Z");

  it.each([
    ["empty string", ""],
    ["whitespace only", "   "],
    ["non-date word", "latest"],
    ["missing day segment", "2026.07"],
    ["invalid month (13)", "2026.13.04"],
    ["invalid day (Feb 30)", "2026.02.30"],
    ["invalid day (month-end overflow, June 31)", "2026.06.31"],
    ["negative-looking", "-2026.07.04"],
    ["garbage", "not-a-version-at-all"],
    ["only numbers, wrong shape", "20260704"],
  ])("does NOT throw for %s (%p) — flags it stale with a null age", (_label, bad) => {
    expect(() => assessYtDlpPinStaleness(bad, now)).not.toThrow();
    const r = assessYtDlpPinStaleness(bad, now);
    expect(r).toEqual<YtDlpPinStaleness>({ ageDays: null, stale: true });
  });

  it("ytDlpPinReleaseDate itself returns null (not a throw) for the same malformed inputs", () => {
    expect(ytDlpPinReleaseDate("")).toBeNull();
    expect(ytDlpPinReleaseDate("2026.13.04")).toBeNull();
    expect(ytDlpPinReleaseDate("2026.02.30")).toBeNull();
    expect(ytDlpPinReleaseDate("garbage")).toBeNull();
  });

  it("accepts a trailing `.patch` segment (e.g. 2025.06.30.232323) — the real-world tag shape", () => {
    const date = ytDlpPinReleaseDate("2025.06.30.232323");
    expect(date).toEqual(new Date(Date.UTC(2025, 5, 30)));
    const r = assessYtDlpPinStaleness("2025.06.30.232323", at("2025-07-05T00:00:00Z"));
    expect(r).toEqual<YtDlpPinStaleness>({ ageDays: 5, stale: false });
  });

  it("tolerates surrounding whitespace in the version string", () => {
    const date = ytDlpPinReleaseDate("  2026.07.04  ");
    expect(date).toEqual(new Date(Date.UTC(2026, 6, 4)));
  });
});

describe("assessYtDlpPinStaleness — determinism (what backs 'warn once' downstream)", () => {
  it("returns byte-identical results across repeated calls with the same inputs", () => {
    const version = "2026.05.01";
    const now = at("2026-07-21T00:00:00Z");
    const first = assessYtDlpPinStaleness(version, now);
    const second = assessYtDlpPinStaleness(version, now);
    const third = assessYtDlpPinStaleness(version, now);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("is a pure function — it never mutates the `now` Date instance it was passed", () => {
    const now = at("2026-07-21T00:00:00Z");
    const before = now.getTime();
    assessYtDlpPinStaleness("2026.05.01", now);
    expect(now.getTime()).toBe(before);
  });
});
