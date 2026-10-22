// @vitest-environment jsdom
/**
 * ⬅️ REWRITTEN 2026-10-21. The caps are read from `PLAN_LIMITS`, never typed:
 * the old plans are back (owner: *"Old plans exactly"*), Max is capped again,
 * and the limit sentence names the plan without restating the Deal count the
 * scenario already prints (owner, 2026-10-20: *"dont have ui repeating same
 * info multiple times"*).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlanEarningsBadge } from "../PlanEarningsBadge";
import {
  computeDealCapacityProjection,
  computePersonalizedPlanProjection,
  FLOW_DEFAULTS,
  formatMoney,
} from "@/lib/landing/earnings-flow";

describe("PlanEarningsBadge Deal capacity copy", () => {
  for (const [plan, name] of [
    ["pro", "Pro"],
    ["max", "Max"],
  ] as const) {
    it(`states ${name}'s scenario at its own Deal limit, the number once`, () => {
      const scenario = computeDealCapacityProjection(FLOW_DEFAULTS, plan, 1);
      render(
        <PlanEarningsBadge
          plan={plan}
          activeDeals={1}
          projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, plan)}
        />,
      );
      const copy = screen.queryByText(/active Deals \(/);
      if (scenario.capacityLimitedByInput) {
        expect(copy).toBeNull();
        return;
      }
      expect(copy).toHaveTextContent(`${scenario.scenarioDeals} active Deals`);
      expect(copy).toHaveTextContent(`That is ${name}'s UGC Deal limit.`);
      const text = copy?.textContent ?? "";
      expect(text.split(`${scenario.scenarioDeals} active Deals`)).toHaveLength(2);
      expect(text).not.toMatch(/no Deal cap|illustration/i);
      // ⛔ One home per figure: the badge already prints their month, so the
      // scenario line does not restate it.
      expect(text).not.toContain(
        formatMoney(computePersonalizedPlanProjection(FLOW_DEFAULTS, plan).totalMonthlyEarnings),
      );
    });
  }

  it("does not add capacity copy when the visitor already runs the scenario's Deals", () => {
    const deals = computeDealCapacityProjection(FLOW_DEFAULTS, "max", 1).scenarioDeals;
    render(
      <PlanEarningsBadge
        plan="max"
        activeDeals={deals}
        projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, "max")}
      />,
    );
    expect(screen.queryByText(/active Deals \(/)).toBeNull();
  });

  it("suppresses the scenario when the input bound changes videos per Deal", () => {
    const highVolume = { ...FLOW_DEFAULTS, videosPerDay: 30 };
    render(
      <PlanEarningsBadge
        plan="max"
        activeDeals={4}
        projection={computePersonalizedPlanProjection(highVolume, "max")}
      />,
    );
    expect(screen.queryByText(/active Deals \(/)).toBeNull();
  });
});
