// @vitest-environment jsdom
/**
 * UI-1 (review, 2026-10-22): the generic "Make up to $X+/mo" panel must explain
 * its own number. Restored PRO is modelled at 9 videos a day on a 10-a-day
 * plan, so the 157.5 hours it hands back would buy 210 videos, but only 30 fit:
 * $750, not $5,250. The panel used to print the uncapped arithmetic and then
 * "Bound by the brands modelled", which is the wrong limit under the wrong sum.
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
  it("Pro states the posting cap that cut the headline, with the figures that make it", () => {
    const c = computePlanCeiling("pro");
    openPanel("pro");
    const cap = screen.getByTestId("badge-headroom-cap");
    expect(cap).toHaveTextContent(`Pro posts up to ${PLAN_LIMITS.pro.postsPerDay} a day`);
    expect(cap).toHaveTextContent(`can only buy ${c.extraVideosPerMonth} more videos, not the ${c.uncappedExtraVideosPerMonth}`);
    expect(screen.getByText(/Bound by this plan's posting cap/)).toBeInTheDocument();
    expect(screen.queryByText(/Bound by the brands modelled/)).toBeNull();
  });

  it("Max, whose headroom does not bind, shows no cap line and keeps its own bound", () => {
    openPanel("max");
    expect(screen.queryByTestId("badge-headroom-cap")).toBeNull();
    expect(screen.getByText(/Bound by an 8-hour day/)).toBeInTheDocument();
  });
});
