/**
 * Capture-anchored dedup safety (test 8).
 *
 * When a payday capture EXTENDS a cycle (target.periodEnd -> captureTime) with
 * NO next cycle present, the daily auto-create sweep must NOT later mint a cycle
 * that overlaps the extended window. The sweep's window math
 * (nextAutoCycleWindow) sets periodStart = max(lastEnd, boundaryAtOrBefore(now))
 * and never backfills, so after the extension `lastEnd` IS captureTime and the
 * next auto window can only start AT OR AFTER captureTime — gapless and
 * overlap-free under the exclusive-upper-bound ([gte, lt)) contract.
 *
 * A representative 10-day-cadence brand: DAYS_OF_MONTH [10, 20, 30] (10-day
 * cycles), a Jun30->Jul10 cycle extended by a capture at Jul 10 15:00. The
 * cadence is illustrative — the invariant is brand-generic.
 */
import { describe, it, expect } from "vitest";
import { nextAutoCycleWindow } from "@/lib/pay-cycle-dates";

const CAPTURE = new Date("2026-07-10T15:00:00.000Z"); // payday + 15h (extended end)
const NOW = new Date("2026-07-10T15:00:00.500Z"); // sweep runs ~now

describe("auto-create dedup after a capture extension (test 8)", () => {
  it("DAYS_OF_MONTH [10,20,30]: next window starts at the extended captureTime — no overlap, no backfill", () => {
    const { periodStart, periodEnd } = nextAutoCycleWindow({
      frequency: "DAYS_OF_MONTH",
      lastEnd: CAPTURE, // the target's NEW (extended) periodEnd
      now: NOW,
      anchorDay: null,
      anchorWeekday: null,
      anchorDays: [10, 20, 30],
    });
    // Starts exactly where the extended cycle ended (never before it → the
    // [Jun30, captureTime) window is never re-covered).
    expect(periodStart.getTime()).toBe(CAPTURE.getTime());
    // Ends at the next paydate strictly after captureTime → Jul 20 00:00 UTC.
    expect(periodEnd.toISOString()).toBe("2026-07-20T00:00:00.000Z");
    // Overlap-free + covers now (idempotent re-run finds lastEnd > now).
    expect(periodStart.getTime()).toBeGreaterThanOrEqual(CAPTURE.getTime());
    expect(periodStart.getTime()).toBeLessThanOrEqual(NOW.getTime());
    expect(periodEnd.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("MONTHLY anchor day 1: extended lastEnd wins over the month-1 boundary — no backfill of the extended sliver", () => {
    const { periodStart } = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: CAPTURE,
      now: NOW,
      anchorDay: 1,
      anchorWeekday: null,
      anchorDays: null,
    });
    // periodStart = max(lastEnd, Jul 1) = captureTime, NOT Jul 1 (never backfills).
    expect(periodStart.getTime()).toBe(CAPTURE.getTime());
  });

  it("the invariant holds generally: periodStart is NEVER before the extended lastEnd", () => {
    for (const anchorDays of [[10, 20, 30], [1, 15], [30]]) {
      const { periodStart } = nextAutoCycleWindow({
        frequency: "DAYS_OF_MONTH",
        lastEnd: CAPTURE,
        now: NOW,
        anchorDay: null,
        anchorWeekday: null,
        anchorDays,
      });
      expect(periodStart.getTime()).toBeGreaterThanOrEqual(CAPTURE.getTime());
    }
  });
});
