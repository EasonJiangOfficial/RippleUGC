// @vitest-environment jsdom
/**
 * ⛳ OWNER, 2026-10-19: Boosted posting on a deal the plan no longer covers is
 * blocked, and the composer / planner rail control says why, with both ways
 * out. The server refuses the save with the same sentence.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { PostRailChoice } from "@/components/posts/PostRailChoice";
import { BOOSTED_DEAL_UNCOVERED_MESSAGE, BOOSTED_DEAL_UNPAID_MESSAGE } from "@/lib/plan/boosted-campaigns";

afterEach(cleanup);

describe("PostRailChoice on an uncovered boosted deal", () => {
  it("Boosted picked: shows the sentence, the switch (deal page) and the upgrade", () => {
    render(<PostRailChoice boostLive rail="BOOSTED" onRailChange={() => {}} uncoveredDealId="c1" />);
    expect(screen.getByTestId("boosted-deal-uncovered").textContent).toContain(BOOSTED_DEAL_UNCOVERED_MESSAGE);
    expect(screen.getByTestId("boosted-deal-uncovered-switch").getAttribute("href")).toBe("/campaigns/c1");
    expect(screen.getByTestId("boosted-deal-uncovered-switch").textContent).toBe("Switch this UGC deal to normal posting");
    expect(screen.getByTestId("boosted-deal-uncovered-upgrade").getAttribute("href")).toBe("/pricing");
  });

  it("an unpaid monthly charge: its own sentence and a top-up, never the upgrade", () => {
    render(<PostRailChoice boostLive rail="BOOSTED" onRailChange={() => {}} uncoveredDealId="c1" uncoveredReason="UNPAID" />);
    expect(screen.getByTestId("boosted-deal-uncovered").textContent).toContain(BOOSTED_DEAL_UNPAID_MESSAGE);
    const second = screen.getByTestId("boosted-deal-uncovered-upgrade");
    expect(second.getAttribute("href")).toBe("/credits");
    expect(second.textContent).toBe("Top up credits");
  });

  it("covered (no id) or Normal picked: no notice", () => {
    const { rerender } = render(<PostRailChoice boostLive rail="BOOSTED" onRailChange={() => {}} />);
    expect(screen.queryByTestId("boosted-deal-uncovered")).toBeNull();
    rerender(<PostRailChoice boostLive rail="NORMAL" onRailChange={() => {}} uncoveredDealId="c1" />);
    expect(screen.queryByTestId("boosted-deal-uncovered")).toBeNull();
  });
});
