// A US zone on purpose: a UTC-midnight day re-read as a local Date lands on
// the PREVIOUS day here, which is the bug these tests pin shut.
process.env.TZ = "America/Los_Angeles";

import { describe, it, expect } from "vitest";
import {
  dayNumber,
  expenseCentsInWindow,
  formatMargin,
  periodWindow,
  profitOf,
  toCents,
  totalExpenses,
  type ExpenseLike,
} from "../expenses";

const TODAY = "2026-10-05";

function oneOff(spentOn: string, amountCents: number, campaignId: string | null = null): ExpenseLike {
  return { spentOn, amountCents, repeatsMonthly: false, endsOn: null, campaignId };
}
function monthly(spentOn: string, amountCents: number, endsOn: string | null = null): ExpenseLike {
  return { spentOn, amountCents, repeatsMonthly: true, endsOn, campaignId: null };
}

describe("period boundaries", () => {
  it("counts a one-off on the first and the last day of the window, not a day outside", () => {
    const w = { from: "2026-10-01", to: "2026-10-31" };
    expect(expenseCentsInWindow(oneOff("2026-10-01", 500), w, TODAY)).toBe(500);
    expect(expenseCentsInWindow(oneOff("2026-10-31", 500), w, TODAY)).toBe(500);
    expect(expenseCentsInWindow(oneOff("2026-09-30", 500), w, TODAY)).toBe(0);
    expect(expenseCentsInWindow(oneOff("2026-11-01", 500), w, TODAY)).toBe(0);
  });

  it("All Time counts every one-off, even a future-dated one", () => {
    const w = { from: null, to: null };
    expect(expenseCentsInWindow(oneOff("2020-01-01", 100), w, TODAY)).toBe(100);
    expect(expenseCentsInWindow(oneOff("2030-01-01", 100), w, TODAY)).toBe(100);
  });

  it("rejects an impossible day instead of rolling it over", () => {
    expect(() => dayNumber("2026-02-30")).toThrow();
    expect(() => dayNumber("2026-10-1")).toThrow();
  });
});

describe("timezones", () => {
  it("a day stays its own day in a US zone (no new Date re-read)", () => {
    // What the API sends: the first ten characters of the UTC-midnight ISO.
    const stored = new Date(Date.UTC(2026, 9, 1));
    expect(stored.getDate()).toBe(30); // the zone is live: local re-read says Sep 30
    const fromApi = stored.toISOString().slice(0, 10);
    expect(fromApi).toBe("2026-10-01");
    const october = { from: "2026-10-01", to: "2026-10-31" };
    expect(expenseCentsInWindow(oneOff(fromApi, 999), october, TODAY)).toBe(999);
  });

  it("the page's month window is local: 11:30pm on Oct 31 is still October", () => {
    const lateNight = new Date(2026, 9, 31, 23, 30); // local time
    expect(periodWindow("month", "", "", lateNight)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(periodWindow("day", "", "", lateNight)).toEqual({ from: "2026-10-31", to: "2026-10-31" });
  });

  it("week starts on Sunday like the earnings cutoff; year on Jan 1; all is open", () => {
    const mon = new Date(2026, 9, 5, 9); // Monday Oct 5
    expect(periodWindow("week", "", "", mon)).toEqual({ from: "2026-10-04", to: "2026-10-05" });
    expect(periodWindow("year", "", "", mon)).toEqual({ from: "2026-01-01", to: "2026-10-05" });
    expect(periodWindow("all", "", "", mon)).toEqual({ from: null, to: "2026-10-05" });
    expect(periodWindow("custom", "2026-09-01T00:00", "", mon)).toEqual({ from: "2026-09-01", to: "2026-10-05" });
  });
});

describe("monthly proration", () => {
  it("a full month costs exactly the amount, whatever its length", () => {
    const e = monthly("2026-01-01", 3000);
    expect(expenseCentsInWindow(e, { from: "2026-02-01", to: "2026-02-28" }, TODAY)).toBe(3000);
    expect(expenseCentsInWindow(e, { from: "2026-03-01", to: "2026-03-31" }, TODAY)).toBe(3000);
  });

  it("a part month gets its share of days", () => {
    // Started Oct 15: 17 of 31 October days.
    const e = monthly("2026-10-15", 3100);
    expect(expenseCentsInWindow(e, { from: "2026-10-01", to: "2026-10-31" }, TODAY)).toBe(1700);
  });

  it("disjoint windows add up to the whole: no double count across a month edge", () => {
    const e = monthly("2026-01-10", 4999);
    const whole = expenseCentsInWindow(e, { from: "2026-03-01", to: "2026-05-31" }, TODAY);
    const parts =
      expenseCentsInWindow(e, { from: "2026-03-01", to: "2026-03-20" }, TODAY) +
      expenseCentsInWindow(e, { from: "2026-03-21", to: "2026-04-30" }, TODAY) +
      expenseCentsInWindow(e, { from: "2026-05-01", to: "2026-05-31" }, TODAY);
    expect(whole).toBe(3 * 4999);
    expect(Math.abs(parts - whole)).toBeLessThanOrEqual(1); // per-window rounding only
  });

  it("stops at endsOn and, with no window end, at today", () => {
    const ended = monthly("2026-01-01", 3000, "2026-02-28");
    expect(expenseCentsInWindow(ended, { from: null, to: null }, TODAY)).toBe(6000);
    // Open-ended, All Time: Jan 1 → Oct 5 = 9 months + 5/31.
    const open = monthly("2026-01-01", 3100);
    expect(expenseCentsInWindow(open, { from: null, to: null }, TODAY)).toBe(9 * 3100 + 500);
    expect(expenseCentsInWindow(monthly("2026-11-01", 3000), { from: null, to: null }, TODAY)).toBe(0);
  });

  it("crosses a year edge", () => {
    const e = monthly("2025-12-01", 3100);
    expect(expenseCentsInWindow(e, { from: "2025-12-17", to: "2026-01-15" }, TODAY)).toBe(1500 + 1500);
  });
});

describe("per-deal split and profit", () => {
  const rows: ExpenseLike[] = [
    oneOff("2026-10-02", 2000, "folk"),
    oneOff("2026-10-03", 500, "vanish"),
    oneOff("2026-10-04", 1000, null),
    oneOff("2026-08-01", 9999, "folk"), // outside the window
  ];
  const w = { from: "2026-10-01", to: "2026-10-31" };

  it("deal costs go to their deal; general costs only lower the overall", () => {
    const t = totalExpenses(rows, w, TODAY);
    expect(t).toEqual({ totalCents: 3500, byCampaign: { folk: 2000, vanish: 500 }, generalCents: 1000 });
    expect(t.totalCents).toBe(Object.values(t.byCampaign).reduce((a, b) => a + b, 0) + t.generalCents);
  });

  it("a deal filter keeps only that deal's costs", () => {
    expect(totalExpenses(rows, w, TODAY, "folk")).toEqual({ totalCents: 2000, byCampaign: { folk: 2000 }, generalCents: 0 });
  });

  it("profit and margin, including a loss and no earnings", () => {
    expect(profitOf(toCents(60), 2000)).toEqual({ profitCents: 4000, marginPct: (4000 / 6000) * 100 });
    expect(profitOf(1000, 2500).profitCents).toBe(-1500);
    expect(profitOf(1000, 2500).marginPct).toBe(-150);
    expect(profitOf(0, 500)).toEqual({ profitCents: -500, marginPct: null });
    expect(formatMargin(null)).toBe("-");
    expect(formatMargin(66.666)).toBe("66.7%");
    expect(formatMargin(-150)).toBe("-150%");
  });

  it("dollars from the API become exact cents", () => {
    expect(toCents(190.1)).toBe(19010);
    expect(toCents(0.29)).toBe(29);
  });
});
