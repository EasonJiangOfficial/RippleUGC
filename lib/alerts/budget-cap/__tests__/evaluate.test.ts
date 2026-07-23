/**
 * Unit tests for the budget-cap spend-alert pure evaluator.
 */
import { describe, it, expect } from "vitest";
import { evaluateBudgetCapAlerts } from "@/lib/alerts/budget-cap/evaluate";
import type { BudgetCapSnapshot } from "@/lib/alerts/budget-cap/evaluate";

function snap(over: Partial<BudgetCapSnapshot> = {}): BudgetCapSnapshot {
  return {
    campaignId: "campaign-1",
    campaignName: "Summer Launch",
    budgetCap: 10_500,
    cycleSpend: 0,
    cycleKey: "2026-07",
    archivedAt: null,
    ...over,
  };
}

describe("evaluateBudgetCapAlerts", () => {
  it("fires nothing when no cap is set (null)", () => {
    expect(evaluateBudgetCapAlerts(snap({ budgetCap: null, cycleSpend: 999_999 }))).toEqual([]);
  });

  it("fires nothing when cap is set but spend is under 80%", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 7_999 }));
    expect(out).toEqual([]);
  });

  it("fires ONLY the 80% alert right at the 80% boundary", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 8_000 }));
    expect(out.map((c) => c.alertType)).toEqual(["BUDGET_CAP_80"]);
  });

  it("fires ONLY the 80% alert between 80% and 100%", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 9_500 }));
    expect(out.map((c) => c.alertType)).toEqual(["BUDGET_CAP_80"]);
  });

  it("fires BOTH the 80% and 100% alerts once spend reaches the cap", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 10_000 }));
    expect(out.map((c) => c.alertType).sort()).toEqual(["BUDGET_CAP_100", "BUDGET_CAP_80"]);
  });

  it("fires BOTH alerts when spend exceeds the cap (never a hard stop)", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 14_200 }));
    expect(out.map((c) => c.alertType).sort()).toEqual(["BUDGET_CAP_100", "BUDGET_CAP_80"]);
  });

  it("never fires for an archived campaign even over cap", () => {
    const out = evaluateBudgetCapAlerts(
      snap({ budgetCap: 10_000, cycleSpend: 20_000, archivedAt: new Date("2026-06-01") }),
    );
    expect(out).toEqual([]);
  });

  it("never fires for a non-positive cap (defensive)", () => {
    expect(evaluateBudgetCapAlerts(snap({ budgetCap: 0, cycleSpend: 500 }))).toEqual([]);
    expect(evaluateBudgetCapAlerts(snap({ budgetCap: -100, cycleSpend: 500 }))).toEqual([]);
  });

  it("never fires for a non-finite or negative spend (defensive)", () => {
    expect(
      evaluateBudgetCapAlerts(snap({ budgetCap: 1000, cycleSpend: Number.POSITIVE_INFINITY })),
    ).toEqual([]);
    expect(evaluateBudgetCapAlerts(snap({ budgetCap: 1000, cycleSpend: -5 }))).toEqual([]);
  });

  it("stamps every candidate with the caller-supplied cycleKey as `period` — the per-cycle dedupe axis", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 10_000, cycleKey: "2026-08" }));
    expect(out.every((c) => c.period === "2026-08")).toBe(true);
    expect(out.every((c) => c.campaignId === "campaign-1")).toBe(true);
  });

  it("copy explicitly disclaims a hard stop — planning number only", () => {
    const out = evaluateBudgetCapAlerts(snap({ budgetCap: 10_000, cycleSpend: 10_000 }));
    for (const c of out) {
      expect(c.message.toLowerCase()).toMatch(/planning number only/);
      expect(c.message.toLowerCase()).toMatch(/never blocks|continue unaffected/);
    }
  });
});
