import { describe, expect, it } from "vitest";
import {
  computeDealCapacityProjection,
  FLOW_DEFAULTS,
  warmupMinutesSavedPerMonth,
} from "../earnings-flow";

describe("pricing Deal capacity scenarios", () => {
  it("caps the Pro scenario at five active Deals", () => {
    const result = computeDealCapacityProjection(FLOW_DEFAULTS, "pro", 1);
    expect(result.dealLimit).toBe(5);
    expect(result.scenarioDeals).toBe(5);
    expect(result.scenarioVideosPerDay).toBe(25);
  });

  it("uses a stated ten-Deal illustration for unlimited Max", () => {
    const result = computeDealCapacityProjection(FLOW_DEFAULTS, "max", 1);
    expect(result.dealLimit).toBe(Infinity);
    expect(result.scenarioDeals).toBe(10);
    expect(result.capacityScenario.totalMonthlyEarnings).toBeGreaterThan(
      result.sameVolume.totalMonthlyEarnings,
    );
  });

  it("does not manufacture a gain when the visitor already has the scenario volume", () => {
    const result = computeDealCapacityProjection(FLOW_DEFAULTS, "max", 10);
    expect(result.scenarioDeals).toBe(10);
    expect(result.capacityScenario.totalMonthlyEarnings).toBe(
      result.sameVolume.totalMonthlyEarnings,
    );
  });

  it("reports when the safety clamp prevents holding videos per Deal constant", () => {
    const max = computeDealCapacityProjection(
      { ...FLOW_DEFAULTS, videosPerDay: 30 },
      "max",
      4,
    );
    const pro = computeDealCapacityProjection(
      { ...FLOW_DEFAULTS, videosPerDay: 20 },
      "pro",
      1,
    );
    expect(max.capacityLimitedByInput).toBe(true);
    expect(pro.capacityLimitedByInput).toBe(true);
  });

  it("displays the same rounded daily volume used to compute earnings", () => {
    const pro = computeDealCapacityProjection(FLOW_DEFAULTS, "pro", 3);
    const max = computeDealCapacityProjection(FLOW_DEFAULTS, "max", 3);
    expect(pro.scenarioVideosPerDay).toBe(8);
    expect(max.scenarioVideosPerDay).toBe(17);
    expect(pro.scenarioVideosPerDay).toBe(pro.capacityScenario.input.videosPerDay);
    expect(max.scenarioVideosPerDay).toBe(max.capacityScenario.input.videosPerDay);
  });

  it("never expands a legacy Pro creator past the enforced five-Deal cap", () => {
    const result = computeDealCapacityProjection(FLOW_DEFAULTS, "pro", 8);
    expect(result.scenarioDeals).toBe(5);
    expect(result.capacityScenario.totalMonthlyEarnings).toBeLessThanOrEqual(
      result.sameVolume.totalMonthlyEarnings,
    );
  });
});

describe("daily four-platform warm-up", () => {
  it("saves no warm-up time on Lite and 20 hours per handled account set", () => {
    expect(warmupMinutesSavedPerMonth("lite")).toBe(0);
    expect(warmupMinutesSavedPerMonth("pro")).toBe(1_200);
    expect(warmupMinutesSavedPerMonth("max")).toBe(3_600);
  });

  it("counts only active Boosted sets, capped by the plan allowance", () => {
    expect(warmupMinutesSavedPerMonth("max", 0, 0)).toBe(0);
    expect(warmupMinutesSavedPerMonth("max", 4, 2)).toBe(2_400);
    expect(warmupMinutesSavedPerMonth("pro", 5, 3)).toBe(1_200);
  });

  it("does not claim personalized warm-up savings without Boosted-set demand", () => {
    expect(computeDealCapacityProjection(FLOW_DEFAULTS, "pro", 1).sameVolume.warmupMinutesSaved).toBe(0);
  });
});
