/**
 * `fmtCompact` feeds the brand dashboard aggregates — Top Creators, Top
 * Videos, the stat cards and the calendar cells — so a unit that fails to
 * carry is user-visible on a brand's own numbers.
 *
 * The carry rule and the `B` tier live in `lib/format-views.ts`
 * (`formatCompactCount`, PR #1556); `fmtCompact` delegates to it so the two
 * surfaces can never print different units for the same number again.
 */
import { describe, it, expect } from "vitest";
import { fmtCompact } from "@/components/leaderboard/format";

describe("fmtCompact", () => {
  it("carries the unit when rounding crosses the boundary", () => {
    expect(fmtCompact(999_950)).toBe("1.0M");
    expect(fmtCompact(999_999)).toBe("1.0M");
    expect(fmtCompact(999_999_950)).toBe("1.0B");
    expect(fmtCompact(-999_950)).toBe("-1.0M");
  });

  it("has a B tier", () => {
    expect(fmtCompact(2_400_000_000)).toBe("2.4B");
  });

  it("never prints a mantissa of 1000", () => {
    for (const n of [999, 1_000, 999_949, 999_950, 999_999_949, 999_999_950]) {
      expect(fmtCompact(n)).not.toMatch(/^1000\./);
    }
  });

  it("keeps its existing contract", () => {
    expect(fmtCompact(8_123_456)).toBe("8.1M");
    expect(fmtCompact(9_400)).toBe("9.4K");
    expect(fmtCompact(412)).toBe("412");
    expect(fmtCompact(12.6)).toBe("13");
    expect(fmtCompact(-1_500)).toBe("-1.5K");
    expect(fmtCompact(0)).toBe("0");
    expect(fmtCompact(Number.NaN)).toBe("0");
    expect(fmtCompact(null as unknown as number)).toBe("0");
  });
});
