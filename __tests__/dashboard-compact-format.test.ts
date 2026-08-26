import { describe, it, expect } from "vitest";

import { fmtCompact } from "@/app/dashboard/format";

/**
 * The creator dashboard held a THIRD private copy of the compact-number
 * ladder (app/dashboard/page.tsx, before this change). It carried the same
 * carry bug fixed in `formatCompactCount` (#1556) and `components/leaderboard/
 * format.ts` (#1559): the unit was picked off the raw value and `.toFixed(1)`
 * rounded afterwards, so 999,950 printed "1000.0K".
 *
 * This copy also has a contract the other two do not: sub-1K values and
 * negatives render comma-grouped through `toLocaleString()`, because the
 * "Net Followers" tile is signed. Both halves are pinned here.
 */
describe("dashboard fmtCompact", () => {
  describe("carry — the bug this file exists for", () => {
    it("carries 999,950 up a unit instead of printing 1000.0K", () => {
      expect(fmtCompact(999_950)).toBe("1.0M");
    });

    it("carries 999.95K up a unit instead of printing 1000.0K", () => {
      expect(fmtCompact(999_950_000)).toBe("1.0B");
    });

    it("has a B tier", () => {
      expect(fmtCompact(1_500_000_000)).toBe("1.5B");
    });
  });

  describe("toLocaleString contract — MUST NOT become compact", () => {
    it("keeps negative net-follower deltas comma-grouped", () => {
      expect(fmtCompact(-1_200)).toBe("-1,200");
    });

    it("keeps a large negative comma-grouped too", () => {
      expect(fmtCompact(-1_250_000)).toBe("-1,250,000");
    });

    it("renders zero as 0", () => {
      expect(fmtCompact(0)).toBe("0");
    });

    it("leaves sub-1K values exact", () => {
      expect(fmtCompact(999)).toBe("999");
      expect(fmtCompact(42)).toBe("42");
    });
  });

  describe("unchanged for ordinary values", () => {
    it("formats thousands and millions the way it always did", () => {
      expect(fmtCompact(1_000)).toBe("1.0K");
      expect(fmtCompact(12_345)).toBe("12.3K");
      expect(fmtCompact(8_123_456)).toBe("8.1M");
    });
  });
});
