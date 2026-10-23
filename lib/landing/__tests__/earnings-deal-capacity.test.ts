/**
 * ⬅️ REWRITTEN 2026-10-21. The caps are read from `PLAN_LIMITS`, never typed:
 * the old plans come back (owner: *"Old plans exactly"*) and Max is capped
 * again, so a suite that typed "5 Deals" and "unlimited Max" would be pinning
 * the V2 plans. The warm-up block is gone with boosted posting: no tier warms
 * an account, so no projection carries warm-up minutes.
 */
import { describe, expect, it } from "vitest";
import {
  INPUT_LIMITS,
  MODELLED_BRANDS,
  computeDealCapacityProjection,
  computePersonalizedPlanProjection,
  FLOW_DEFAULTS,
} from "../earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";

const scenarioFor = (plan: "pro" | "max", active: number) => {
  const cap = PLAN_LIMITS[plan].campaigns;
  return Number.isFinite(cap) ? cap : Math.max(active, MODELLED_BRANDS.max);
};

describe("pricing Deal capacity scenarios", () => {
  it("caps each plan's scenario at its own enforced Deal limit", () => {
    for (const plan of ["pro", "max"] as const) {
      const result = computeDealCapacityProjection(FLOW_DEFAULTS, plan, 1);
      expect(result.dealLimit).toBe(PLAN_LIMITS[plan].campaigns);
      expect(result.scenarioDeals).toBe(scenarioFor(plan, 1));
      expect(result.scenarioVideosPerDay).toBe(
        Math.min(
          INPUT_LIMITS.videosPerDay.max,
          FLOW_DEFAULTS.videosPerDay * result.scenarioDeals,
        ),
      );
    }
  });

  it("does not manufacture a gain when the visitor already runs the scenario's Deals", () => {
    const deals = scenarioFor("max", 1);
    const result = computeDealCapacityProjection(FLOW_DEFAULTS, "max", deals);
    expect(result.scenarioDeals).toBe(deals);
    expect(result.capacityScenario.totalMonthlyEarnings).toBe(
      result.sameVolume.totalMonthlyEarnings,
    );
  });

  it("reports when the safety clamp prevents holding videos per Deal constant", () => {
    const max = computeDealCapacityProjection(
      { ...FLOW_DEFAULTS, videosPerDay: INPUT_LIMITS.videosPerDay.max },
      "max",
      1,
    );
    expect(max.capacityLimitedByInput).toBe(scenarioFor("max", 1) > 1);
  });

  it("displays the same rounded daily volume used to compute earnings", () => {
    for (const plan of ["pro", "max"] as const) {
      const result = computeDealCapacityProjection(FLOW_DEFAULTS, plan, 3);
      expect(result.scenarioVideosPerDay).toBe(
        result.capacityScenario.input.videosPerDay,
      );
    }
  });

  it("never expands a creator past the enforced Pro Deal cap", () => {
    const over = PLAN_LIMITS.pro.campaigns + 3;
    const result = computeDealCapacityProjection(FLOW_DEFAULTS, "pro", over);
    expect(result.scenarioDeals).toBe(PLAN_LIMITS.pro.campaigns);
    expect(result.capacityScenario.totalMonthlyEarnings).toBeLessThanOrEqual(
      result.sameVolume.totalMonthlyEarnings,
    );
  });
});

describe("no warm-up after boosted posting ended", () => {
  it("no projection carries warm-up minutes, on any tier", () => {
    for (const plan of ["free", "lite", "pro", "max"] as const) {
      const projection = computePersonalizedPlanProjection(FLOW_DEFAULTS, plan);
      expect(projection).not.toHaveProperty("warmupMinutesSaved");
      expect(projection).not.toHaveProperty("warmupAccounts");
    }
  });
});
