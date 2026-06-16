/**
 * Pin the published Pro daily refresh cap to 3.
 *
 * The cap is the truth in `SiteSettings.maxProRefreshes` (DB), but the public
 * comparison table on the pricing page reads from `PLAN_LIMITS.pro` in
 * `lib/plan-features.ts`. If the two ever drift, the marketing copy lies. This
 * test pins the constant so a regression here fails CI rather than shipping
 * silently.
 *
 * Also asserts UTC day arithmetic does the right thing around the DST
 * spring-forward (US/Eastern, 2026-03-08): the UTC instants on either side
 * of the local DST cutover still land on the same UTC day, so the refresh
 * counter is unaffected by DST transitions. Wall-clock local-day logic
 * (the old `toDateString()` / `isSameDay`) could double-count or skip a reset
 * across DST — UTC day comparison can't.
 */
import { describe, it, expect } from "vitest";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { isSameUtcDay } from "@/lib/date-utc";

describe("PLAN_LIMITS pro daily refresh cap", () => {
  it("is 3 (the published Pro cap, mirrors SiteSettings.maxProRefreshes)", () => {
    expect(PLAN_LIMITS.pro.refreshesPerDay).toBe(3);
  });

  it("free cap is 0 (refresh is a paid feature; mirrors the hardcoded 0 in both refresh routes)", () => {
    expect(PLAN_LIMITS.free.refreshesPerDay).toBe(0);
  });

  it("max cap is 5 (mirrors SiteSettings.maxMaxRefreshes)", () => {
    expect(PLAN_LIMITS.max.refreshesPerDay).toBe(5);
  });
});

describe("UTC day comparison around DST", () => {
  it("two instants on the same UTC day return true even across local DST", () => {
    // US/Eastern DST starts 2026-03-08 02:00 → 03:00 local. Pick two UTC
    // instants on the same UTC day that straddle the local cutover.
    const a = new Date(Date.UTC(2026, 2, 8, 6, 0, 0)); // 01:00 EST
    const b = new Date(Date.UTC(2026, 2, 8, 8, 0, 0)); // 04:00 EDT
    expect(isSameUtcDay(a, b)).toBe(true);
  });

  it("instants 24h apart return false (true date rollover)", () => {
    const a = new Date(Date.UTC(2026, 4, 22, 23, 30, 0));
    const b = new Date(Date.UTC(2026, 4, 23, 12, 0, 0));
    expect(isSameUtcDay(a, b)).toBe(false);
  });

  it("late-night UTC same-day stays same day", () => {
    const a = new Date(Date.UTC(2026, 4, 23, 0, 5, 0));
    const b = new Date(Date.UTC(2026, 4, 23, 23, 55, 0));
    expect(isSameUtcDay(a, b)).toBe(true);
  });
});
