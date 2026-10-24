// @vitest-environment jsdom
/**
 * UI-1 (review, 2026-10-22): the generic "Make up to $X+/mo" panel must explain
 * its own number. When a posting cap cuts the headline (Pro at 10 a day,
 * 2026-10-21 to 2026-10-23) the panel must name the cap, not "Bound by the
 * brands modelled". At Pro's 20 a day (2026-10-23) nothing is cut.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlanEarningsBadge } from "../PlanEarningsBadge";
import { computePlanCeiling } from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";

function openPanel(plan: "pro" | "max") {
  render(<PlanEarningsBadge plan={plan} />);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
}

describe("PlanEarningsBadge why panel", () => {
  // 2026-10-23 ruling: Pro posts 20 a day, so its 9 a day leave room for all
  // 210 videos and the cap no longer cuts the headline.
  it("Pro, whose 20-a-day headroom no longer binds, shows no cap line and its own bound", () => {
    const c = computePlanCeiling("pro");
    expect(c.extraVideosPerMonth).toBe(c.uncappedExtraVideosPerMonth);
    expect(PLAN_LIMITS.pro.postsPerDay).toBe(20);
    openPanel("pro");
    expect(screen.queryByTestId("badge-headroom-cap")).toBeNull();
    expect(screen.getByText(/Bound by the brands modelled/)).toBeInTheDocument();
    expect(screen.queryByText(/Bound by this plan's posting cap/)).toBeNull();
  });

  it("Max, whose headroom does not bind, shows no cap line and keeps its own bound", () => {
    openPanel("max");
    expect(screen.queryByTestId("badge-headroom-cap")).toBeNull();
    expect(screen.getByText(/Bound by an 8-hour day/)).toBeInTheDocument();
  });
});
