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
import { PLAN_LIMITS } from "@/lib/plan-features";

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

  // UI-2 (2026-10-22): the scenario scales videos per Deal up to the Deal
  // limit, which can pass the plan's daily posting cap. The extra videos still
  // earn, but by hand, and the line says so in the plan's own numbers.
  // 2026-10-23 ruling: Pro posts 20 a day, so only Max's scenario passes its cap.
  it("pro: a scenario under the 20-a-day cap says nothing stays manual", () => {
    const scenario = computeDealCapacityProjection(FLOW_DEFAULTS, "pro", 1);
    expect(scenario.scenarioVideosPerDay).toBeLessThanOrEqual(PLAN_LIMITS.pro.postsPerDay);
    render(
      <PlanEarningsBadge plan="pro" activeDeals={1} projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, "pro")} />,
    );
    expect(screen.getByText(/active Deals \(/)).not.toHaveTextContent(/stay manual/);
  });

  for (const plan of ["max"] as ("pro" | "max")[]) {
    it(`${plan}: a scenario past the daily posting cap says how many a day stay manual`, () => {
      const scenario = computeDealCapacityProjection(FLOW_DEFAULTS, plan, 1);
      expect(scenario.capacityLimitedByInput).toBe(false);
      const manual = scenario.scenarioVideosPerDay - PLAN_LIMITS[plan].postsPerDay;
      expect(manual).toBeGreaterThan(0);
      render(
        <PlanEarningsBadge plan={plan} activeDeals={1} projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, plan)} />,
      );
      const copy = screen.getByText(/active Deals \(/);
      expect(copy).toHaveTextContent(
        `Past ${plan === "pro" ? "Pro" : "Max"}'s daily posting limit, ${manual} a day would stay manual.`,
      );
      // One home per figure: the card's own list prints posts a day.
      expect(copy).not.toHaveTextContent(`${PLAN_LIMITS[plan].postsPerDay} a day`);
    });
  }

  it("a scenario inside the daily posting cap adds no manual sentence", () => {
    const light = { ...FLOW_DEFAULTS, videosPerDay: 1 };
    render(<PlanEarningsBadge plan="pro" activeDeals={1} projection={computePersonalizedPlanProjection(light, "pro")} />);
    const copy = screen.getByText(/active Deals \(/);
    expect(copy).toHaveTextContent("That is Pro's UGC Deal limit.");
    expect(copy).not.toHaveTextContent(/stay manual/);
  });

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
