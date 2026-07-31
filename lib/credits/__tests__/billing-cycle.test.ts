/**
 * `cycleKey` derivation (lib/credits/billing-cycle.ts).
 *
 * `lib/credits/cycle.ts:30-34` hands this responsibility to the caller in
 * writing: the key MUST come from the billing period, never from wall-clock
 * "now". This file is the proof that it does.
 *
 * Every assertion below is written to DIE if the derivation degrades to a
 * calendar month off the clock — which is the one mistake that is both easy to
 * make and completely silent in production.
 */
import { describe, it, expect } from "vitest";

import {
  MAX_BILLING_ANCHOR_DAY,
  billingAnchorDay,
  billingCycleKey,
  billingPeriodStart,
  formatCycleKey,
  previousBillingCycleKey,
  previousBillingPeriodStart,
} from "@/lib/credits/billing-cycle";

const on = (iso: string) => ({ createdAt: new Date(iso) });

describe("billingAnchorDay — where a user's month turns over", () => {
  it("is the UTC day-of-month the account was created", () => {
    expect(billingAnchorDay(on("2025-03-15T09:30:00.000Z"))).toBe(15);
    expect(billingAnchorDay(on("2025-03-01T00:00:00.000Z"))).toBe(1);
  });

  it("clamps past the 28th so every month actually has the day", () => {
    // February is the reason. An anchor of 29/30/31 does not exist in every
    // month, and `Date.UTC(y, m, 31)` silently rolls into the NEXT month —
    // which would move the user's cycle boundary around the calendar.
    expect(billingAnchorDay(on("2025-01-29T00:00:00.000Z"))).toBe(28);
    expect(billingAnchorDay(on("2025-01-31T23:59:59.000Z"))).toBe(28);
    expect(MAX_BILLING_ANCHOR_DAY).toBe(28);
  });

  it("reads the UTC day, not the local one", () => {
    // 2025-03-15T23:00Z is still the 16th in some zones. A local-time read
    // would give this user two different anchors depending on where the worker
    // process happens to run.
    expect(billingAnchorDay(on("2025-03-15T23:00:00.000Z"))).toBe(15);
  });
});

describe("billingPeriodStart — which period contains `now`", () => {
  const user = on("2025-03-15T09:30:00.000Z"); // anchor: the 15th

  it("on/after the anchor day, the period started THIS month", () => {
    expect(formatCycleKey(billingPeriodStart(user, new Date("2026-07-15T03:00:00Z")))).toBe(
      "2026-07-15",
    );
    expect(formatCycleKey(billingPeriodStart(user, new Date("2026-07-31T23:59:59Z")))).toBe(
      "2026-07-15",
    );
  });

  it("before the anchor day, the period started LAST month", () => {
    expect(formatCycleKey(billingPeriodStart(user, new Date("2026-07-14T23:59:59Z")))).toBe(
      "2026-06-15",
    );
    expect(formatCycleKey(billingPeriodStart(user, new Date("2026-07-01T00:00:00Z")))).toBe(
      "2026-06-15",
    );
  });

  it("rolls the YEAR back over the January boundary", () => {
    expect(formatCycleKey(billingPeriodStart(user, new Date("2026-01-02T03:00:00Z")))).toBe(
      "2025-12-15",
    );
    expect(formatCycleKey(previousBillingPeriodStart(user, new Date("2026-01-02T03:00:00Z")))).toBe(
      "2025-11-15",
    );
  });

  it("the clamped 28th anchor never spills into a neighbouring month", () => {
    const clamped = on("2025-01-31T00:00:00.000Z"); // anchor: 28
    expect(formatCycleKey(billingPeriodStart(clamped, new Date("2026-03-01T03:00:00Z")))).toBe(
      "2026-02-28",
    );
    expect(formatCycleKey(billingPeriodStart(clamped, new Date("2026-03-28T03:00:00Z")))).toBe(
      "2026-03-28",
    );
  });
});

describe("THE KEY IS NOT WALL-CLOCK — the failure this module exists to prevent", () => {
  const anchored15th = on("2025-03-15T09:30:00.000Z");

  it("a whole billing period maps to ONE key, even across a month boundary", () => {
    // ⚠️ THE CENTRAL CLAIM. The period 2026-07-15 → 2026-08-15 is ONE allotment.
    // A `${y}-${m}` key off the clock calls the first half "2026-07" and the
    // second half "2026-08", so the cron mints a SECOND grant on 2026-08-01 for
    // a period that has not ended — and CreditCycleEvent's unique triple cannot
    // object, because the two keys genuinely differ.
    const withinOnePeriod = [
      "2026-07-15T03:00:00Z",
      "2026-07-20T03:00:00Z",
      "2026-07-31T23:59:59Z",
      "2026-08-01T03:00:00Z", // ← a NEW calendar month, the SAME billing period
      "2026-08-14T23:59:59Z",
    ];
    const keys = new Set(
      withinOnePeriod.map((t) => billingCycleKey(anchored15th, new Date(t))),
    );
    expect([...keys]).toEqual(["2026-07-15"]);
  });

  it("the key changes exactly ONCE per period, on the anchor day", () => {
    expect(billingCycleKey(anchored15th, new Date("2026-08-14T23:59:59Z"))).toBe("2026-07-15");
    expect(billingCycleKey(anchored15th, new Date("2026-08-15T00:00:00Z"))).toBe("2026-08-15");
  });

  it("differs from a calendar-month key for any anchor that is not the 1st", () => {
    // A guard on the guard: if this ever stops differing, every assertion above
    // could be satisfied by the very implementation they exist to reject.
    const now = new Date("2026-08-01T03:00:00Z");
    const calendarMonthKey = "2026-08";
    expect(billingCycleKey(anchored15th, now).startsWith(calendarMonthKey)).toBe(false);
    expect(billingCycleKey(anchored15th, now)).toBe("2026-07-15");
  });

  it("a user anchored on the 1st still gets a period-START key, not a month key", () => {
    const anchored1st = on("2025-03-01T00:00:00.000Z");
    expect(billingCycleKey(anchored1st, new Date("2026-08-09T03:00:00Z"))).toBe("2026-08-01");
  });

  it("A LATE OR RE-RUN CRON NAMES THE SAME CYCLE — expiry cannot hit the wrong month", () => {
    // cycle.ts:20-28: a retried expiry that re-derived a fresh key from `now`
    // would sweep the NEXT cycle's balance under the OLD cycle's name.
    const onTime = new Date("2026-08-15T03:00:00Z");
    const twoDaysLate = new Date("2026-08-17T03:00:00Z");
    expect(previousBillingCycleKey(anchored15th, twoDaysLate)).toBe(
      previousBillingCycleKey(anchored15th, onTime),
    );
    expect(previousBillingCycleKey(anchored15th, onTime)).toBe("2026-07-15");
  });
});

describe("previous vs current — the pair the driver uses", () => {
  it("previous is exactly one period before current", () => {
    const user = on("2025-03-15T09:30:00.000Z");
    const now = new Date("2026-08-20T03:00:00Z");
    expect(billingCycleKey(user, now)).toBe("2026-08-15");
    expect(previousBillingCycleKey(user, now)).toBe("2026-07-15");
  });

  it("today's previous key equals the key that was current one period ago", () => {
    // The property that makes "expire the cycle that just closed" correct: the
    // driver must name the SAME string it granted last month, or the expiry
    // records against a cycle that was never opened.
    const user = on("2025-06-09T12:00:00.000Z");
    const now = new Date("2026-08-09T03:00:00Z");
    const aPeriodAgo = new Date("2026-07-09T03:00:00Z");
    expect(previousBillingCycleKey(user, now)).toBe(billingCycleKey(user, aPeriodAgo));
  });
});
