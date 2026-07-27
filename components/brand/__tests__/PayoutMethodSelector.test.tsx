// @vitest-environment jsdom
/**
 * PayoutMethodSelector — post-Wise-launch copy + reachability contract.
 *
 * Wise is LAUNCHED (switches ON, empty allowlist = all brands). The selector's
 * copy must be TRUTHFUL per state and must never say "coming soon":
 *
 *   1. unconnected            → Wise chip is ACTIONABLE, labelled "· Connect Wise
 *                               first", and clicking it deep-links to the connect
 *                               card (onConnectWise) instead of trying to save an
 *                               un-selectable rail. Caption is an invitation.
 *   2. connected + gate ON    → Wise chip is selectable normally (onSelect).
 *   3. connected + gate OFF   → amber "temporarily disabled" branch.
 *   4. selected WISE + uncon. → amber points at the connect card (no "not live").
 *
 * The word "Coming soon" / "aren't live yet" must appear in NO state.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import { PayoutMethodSelector } from "@/components/brand/PayoutMethodSelector";

type Props = React.ComponentProps<typeof PayoutMethodSelector>;

function renderSelector(over: Partial<Props> = {}) {
  const onSelect = vi.fn();
  const onConnectWise = vi.fn();
  const props: Props = {
    payoutMethod: "STRIPE_CONNECT",
    hasConnectedWise: false,
    hasActiveConnectFunding: true,
    wisePayoutsEnabled: true,
    stripeConnectEnabled: true,
    saving: false,
    error: "",
    onSelect,
    onConnectWise,
    ...over,
  };
  render(<PayoutMethodSelector {...props} />);
  return { onSelect, onConnectWise };
}

const wiseChip = () => screen.getByRole("button", { name: /Wise \(batch payout\)/ });

beforeEach(() => vi.clearAllMocks());

describe("PayoutMethodSelector — never pre-launch copy", () => {
  it("never renders 'Coming soon' in any state", () => {
    const states: Partial<Props>[] = [
      { payoutMethod: "STRIPE_CONNECT", hasConnectedWise: false },
      { payoutMethod: "STRIPE_CONNECT", hasConnectedWise: true },
      { payoutMethod: "WISE", hasConnectedWise: true, wisePayoutsEnabled: true },
      { payoutMethod: "WISE", hasConnectedWise: true, wisePayoutsEnabled: false },
      { payoutMethod: "WISE", hasConnectedWise: false },
    ];
    for (const s of states) {
      const { unmount } = render(
        <PayoutMethodSelector
          payoutMethod="STRIPE_CONNECT"
          hasConnectedWise={false}
          hasActiveConnectFunding
          wisePayoutsEnabled
          stripeConnectEnabled
          saving={false}
          error=""
          onSelect={() => {}}
          onConnectWise={() => {}}
          {...s}
        />,
      );
      expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/aren't live yet/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/aren’t live yet/i)).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe("PayoutMethodSelector — state 1: Wise unconnected (Stripe-selected brand)", () => {
  it("labels the Wise chip '· Connect Wise first' and keeps it actionable (not disabled)", () => {
    renderSelector({ payoutMethod: "STRIPE_CONNECT", hasConnectedWise: false });
    const chip = wiseChip();
    expect(chip).toBeEnabled();
    expect(within(chip).getByText(/Connect Wise first/)).toBeInTheDocument();
  });

  it("clicking the unconnected Wise chip deep-links to the connect card, NOT a save", () => {
    const { onSelect, onConnectWise } = renderSelector({
      payoutMethod: "STRIPE_CONNECT",
      hasConnectedWise: false,
    });
    fireEvent.click(wiseChip());
    expect(onConnectWise).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("renders an accurate Wise invitation caption (from-your-balance, connect to enable)", () => {
    renderSelector({ payoutMethod: "STRIPE_CONNECT", hasConnectedWise: false });
    expect(
      screen.getByText(/Pay creators from your own Wise balance/i),
    ).toBeInTheDocument();
  });
});

describe("PayoutMethodSelector — state 2: Wise connected + gate ON", () => {
  it("makes the Wise chip selectable (onSelect) with no 'Connect Wise first' suffix", () => {
    const { onSelect, onConnectWise } = renderSelector({
      payoutMethod: "STRIPE_CONNECT",
      hasConnectedWise: true,
      wisePayoutsEnabled: true,
    });
    const chip = wiseChip();
    expect(chip).toBeEnabled();
    expect(within(chip).queryByText(/Connect Wise first/)).not.toBeInTheDocument();
    fireEvent.click(chip);
    expect(onSelect).toHaveBeenCalledWith("WISE");
    expect(onConnectWise).not.toHaveBeenCalled();
  });
});

describe("PayoutMethodSelector — state 3: Wise connected + gate OFF (admin kill switch)", () => {
  it("shows the amber 'temporarily disabled' branch", () => {
    renderSelector({
      payoutMethod: "WISE",
      hasConnectedWise: true,
      wisePayoutsEnabled: false,
    });
    expect(
      screen.getByText(/Wise payouts are temporarily disabled/i),
    ).toBeInTheDocument();
  });
});

describe("PayoutMethodSelector — state 4: selected WISE but not connected", () => {
  it("points the amber warning at the connect card without any 'not live' copy", () => {
    renderSelector({ payoutMethod: "WISE", hasConnectedWise: false });
    expect(
      screen.getByText(/Connect your Wise account .* to enable batch payouts/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/aren't live yet/i)).not.toBeInTheDocument();
  });
});
