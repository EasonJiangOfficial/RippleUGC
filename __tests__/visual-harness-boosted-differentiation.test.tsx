// @vitest-environment jsdom
/**
 * Mount the REAL PremiumRailControl on the harness fixtures. A full
 * BoostedDifferentiation render needs the app router (CampaignCard); this
 * is the half that used to be hidden by the always-true stub.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";
import { HARNESS_PREMIUM_RAIL_GATES } from "@/e2e/visual/fixtures/boosted-differentiation";

describe("harness gates through the real rail control", () => {
  it("eligible + boosted campaign is live", () => {
    render(
      <PremiumRailControl
        gate={HARNESS_PREMIUM_RAIL_GATES.eligible}
        checked={false}
        onChange={vi.fn()}
        testId="harness-rail-boosted"
        platformCount={2}
        campaignBoosted
      />,
    );
    expect(screen.getByTestId("harness-rail-boosted")).toBeTruthy();
    expect(screen.queryByTestId("harness-rail-boosted-blocked")).toBeNull();
  });

  it("eligible + normal campaign is greyed with a reason", () => {
    render(
      <PremiumRailControl
        gate={HARNESS_PREMIUM_RAIL_GATES.eligible}
        checked={false}
        onChange={vi.fn()}
        testId="harness-rail-normal"
        platformCount={2}
        campaignBoosted={false}
        campaignId="camp-normal"
      />,
    );
    expect(screen.getByTestId("harness-rail-normal-blocked")).toBeTruthy();
  });

  it("ineligible and rail-locked render nothing", () => {
    for (const [world, testId] of [
      ["ineligible", "harness-rail-ineligible"],
      ["railLocked", "harness-rail-locked"],
    ] as const) {
      const { container, unmount } = render(
        <PremiumRailControl
          gate={HARNESS_PREMIUM_RAIL_GATES[world]}
          checked={false}
          onChange={vi.fn()}
          testId={testId}
          platformCount={2}
          campaignBoosted
        />,
      );
      expect(container).toBeEmptyDOMElement();
      expect(screen.queryByTestId(`${testId}-block`)).toBeNull();
      unmount();
    }
  });

  it("credit-short is offered and names the shortfall", () => {
    render(
      <PremiumRailControl
        gate={HARNESS_PREMIUM_RAIL_GATES.creditShort}
        checked={false}
        onChange={vi.fn()}
        testId="harness-rail-short"
        platformCount={2}
        campaignBoosted
      />,
    );
    expect(screen.getByTestId("harness-rail-short-blocked").textContent ?? "").toMatch(
      /top up/i,
    );
  });
});
