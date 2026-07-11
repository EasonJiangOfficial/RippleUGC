/**
 * lib/pay-cycle-dates.ts — formatPayCycleWindow (client-side display label).
 *
 * Real bug (owner-reported, prod-data-confirmed, screenshot): the brand
 * payments creator roster showed "Owed by creator for Jun 29 to Jul 9, 2026"
 * for a cycle whose STORED window was exactly
 * 2026-06-30T00:00:00Z -> 2026-07-10T00:00:00Z. Cause: the old
 * cycleOptionLabel formatted the UTC-midnight boundaries with date-fns
 * `format(new Date(iso))`, which renders in the browser's LOCAL timezone —
 * in PDT (UTC-7) both boundaries shifted back a day, showing Jun 29 / Jul 9
 * instead of the correct Jun 30 / Jul 10.
 *
 * Display convention (unified with the app's other two UTC-safe pay-cycle
 * displays — formatCycleRange in app/brand/payments/page.tsx and
 * fmtCycleLabel in app/brand/dashboard/BrandOverviewSection.tsx): periodStart
 * and periodEnd are shown LITERALLY as their UTC calendar dates. The bug
 * being fixed is ONLY the local-tz shift, not periodEnd's exclusive/inclusive
 * status in the payout math.
 *
 * Run the whole file under a deliberately non-UTC zone (America/Los_Angeles,
 * the exact zone from the bug report) — matches the convention already used
 * by lib/__tests__/pay-cycle-monthly-boundary.test.ts for the same class of
 * defect. formatPayCycleWindow is implemented with pure `getUTC*` field
 * extraction, so under the OLD (buggy) local-tz-formatting implementation
 * these assertions go RED in this file, and stay GREEN under the fix
 * regardless of TZ. (Verified manually: temporarily reverting the helper to
 * `format(new Date(iso), "MMM d")` makes the first test below fail with
 * "Jun 29 to Jul 9, 2026" instead of the expected "Jun 30 to Jul 10, 2026".)
 */
process.env.TZ = "America/Los_Angeles";

import { describe, it, expect } from "vitest";
import { formatPayCycleWindow } from "@/lib/pay-cycle-dates";

describe("formatPayCycleWindow", () => {
  it("renders periodStart and periodEnd LITERALLY as UTC calendar dates (the reported bug)", () => {
    // Exact prod-confirmed window from the bug report.
    expect(
      formatPayCycleWindow(
        "2026-06-30T00:00:00.000Z",
        "2026-07-10T00:00:00.000Z",
      ),
    ).toBe("Jun 30 to Jul 10, 2026");
  });

  it("shows the year on BOTH ends when the window crosses a year boundary", () => {
    expect(
      formatPayCycleWindow(
        "2025-12-26T00:00:00.000Z",
        "2026-01-06T00:00:00.000Z",
      ),
    ).toBe("Dec 26, 2025 to Jan 6, 2026");
  });

  it("collapses to one date when periodStart and periodEnd literally fall on the same UTC calendar day (degenerate case)", () => {
    expect(
      formatPayCycleWindow(
        "2026-07-01T00:00:00.000Z",
        "2026-07-01T18:00:00.000Z",
      ),
    ).toBe("Jul 1, 2026");
  });

  it("is independent of the runner's local timezone (America/Los_Angeles here, matches the PDT bug report)", () => {
    expect(process.env.TZ).toBe("America/Los_Angeles");
    // Same window as the first test — if this file were somehow running in
    // UTC, the fixed implementation would give the identical answer (that's
    // the point: getUTC* extraction never looks at process.env.TZ at all).
    expect(
      formatPayCycleWindow(
        "2026-06-30T00:00:00.000Z",
        "2026-07-10T00:00:00.000Z",
      ),
    ).toBe("Jun 30 to Jul 10, 2026");
  });

  it("omits the year on the start date when both ends fall in the same year", () => {
    expect(
      formatPayCycleWindow(
        "2026-05-01T00:00:00.000Z",
        "2026-06-01T00:00:00.000Z",
      ),
    ).toBe("May 1 to Jun 1, 2026");
  });
});
