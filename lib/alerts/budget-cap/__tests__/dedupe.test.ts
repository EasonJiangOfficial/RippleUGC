/**
 * End-to-end dedupe test: evaluateBudgetCapAlerts' candidates piped into the
 * SHARED lib/alerts/campaign-trends/persist.ts planWrites — proving budget-cap
 * alerts reuse the existing campaign-trend dedupe mechanism (composite-unique
 * upsert + cooldownUntil) rather than re-implementing their own.
 *
 * Mutation check: if the per-cycle `period` stamping in evaluate.ts were
 * dropped (e.g. every call used a fixed "cycle" string instead of the caller's
 * cycleKey), the "a NEW cycle re-fires" test below would fail — the second
 * cycle's candidate would collide with the first cycle's still-not-expired row
 * and get skipped instead of upserted. Similarly, if planWrites's cooldown
 * check were removed, the "same cycle does not re-fire" test would fail.
 */
import { describe, it, expect } from "vitest";
import { evaluateBudgetCapAlerts } from "@/lib/alerts/budget-cap/evaluate";
import { planWrites, type ExistingCampaignTrendAlertRow } from "@/lib/alerts/campaign-trends/persist";

const CYCLE_1 = new Date("2026-07-10T12:00:00.000Z");
const CYCLE_2 = new Date("2026-08-10T12:00:00.000Z");

function snapshot(cycleKey: string) {
  return {
    campaignId: "campaign-1",
    campaignName: "Summer Launch",
    budgetCap: 10_000,
    cycleSpend: 9_000, // 90% — crosses 80%, not 100%
    cycleKey,
    archivedAt: null,
  };
}

describe("budget-cap alerts — dedupe via the reused campaign-trends persist plan", () => {
  it("fires (upserts) on the FIRST evaluation of a cycle — no existing rows", () => {
    const candidates = evaluateBudgetCapAlerts(snapshot("2026-07"));
    expect(candidates).toHaveLength(1); // only BUDGET_CAP_80 at 90%

    const plan = planWrites([], candidates, CYCLE_1);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].candidate.alertType).toBe("BUDGET_CAP_80");
    expect(plan.skippedInCooldown).toBe(0);
  });

  it("does NOT re-fire on a second evaluation within the SAME cycle (one alert per threshold per cycle)", () => {
    const cycleKey = "2026-07";
    const first = evaluateBudgetCapAlerts(snapshot(cycleKey));
    const firstPlan = planWrites([], first, CYCLE_1);
    expect(firstPlan.upserts).toHaveLength(1);

    // Simulate the row now existing (as executeTrendWritePlan would have
    // created it), then evaluate AGAIN later the same cycle.
    const existingRows: ExistingCampaignTrendAlertRow[] = [
      {
        id: "row-1",
        campaignId: "campaign-1",
        alertType: "BUDGET_CAP_80",
        period: cycleKey,
        cooldownUntil: firstPlan.upserts[0].cooldownUntil,
        dismissedAt: null,
      },
    ];
    const laterSameCycle = new Date(CYCLE_1.getTime() + 3 * 24 * 60 * 60 * 1000); // +3 days
    const second = evaluateBudgetCapAlerts(snapshot(cycleKey));
    const secondPlan = planWrites(existingRows, second, laterSameCycle);

    expect(secondPlan.upserts).toHaveLength(0);
    expect(secondPlan.skippedInCooldown).toBe(1);
  });

  it("DOES re-fire once a NEW pay cycle starts (fresh period key, fresh dedupe row)", () => {
    const cycleKeyOld = "2026-07";
    const cycleKeyNew = "2026-08";

    const oldCandidates = evaluateBudgetCapAlerts(snapshot(cycleKeyOld));
    const oldPlan = planWrites([], oldCandidates, CYCLE_1);
    const existingRows: ExistingCampaignTrendAlertRow[] = [
      {
        id: "row-1",
        campaignId: "campaign-1",
        alertType: "BUDGET_CAP_80",
        period: cycleKeyOld,
        cooldownUntil: oldPlan.upserts[0].cooldownUntil, // still in the future — 90 day cooldown
        dismissedAt: null,
      },
    ];

    const newCandidates = evaluateBudgetCapAlerts(snapshot(cycleKeyNew));
    const newPlan = planWrites(existingRows, newCandidates, CYCLE_2);

    // The new cycle's candidate has a DIFFERENT `period`, so it doesn't match
    // the old row's key at all — it's a brand-new upsert, unaffected by the
    // old row's still-unexpired cooldown.
    expect(newPlan.upserts).toHaveLength(1);
    expect(newPlan.upserts[0].candidate.period).toBe(cycleKeyNew);
    expect(newPlan.skippedInCooldown).toBe(0);
  });

  it("never produces a candidate at all under 80% — nothing to dedupe", () => {
    const candidates = evaluateBudgetCapAlerts({
      campaignId: "campaign-1",
      campaignName: "Summer Launch",
      budgetCap: 10_000,
      cycleSpend: 5_000,
      cycleKey: "2026-07",
      archivedAt: null,
    });
    expect(candidates).toEqual([]);
    const plan = planWrites([], candidates, CYCLE_1);
    expect(plan.upserts).toHaveLength(0);
  });
});
