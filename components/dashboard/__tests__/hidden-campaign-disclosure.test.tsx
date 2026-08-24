// @vitest-environment jsdom
/**
 * The cross-org disclosure above the dashboard stat row.
 *
 * Under a read-only "View as" session the tenant guard withholds campaigns
 * owned by ANOTHER organisation — the single exclusion the owner permits. The
 * resulting Earnings figure is therefore smaller than the creator's own, and
 * the owner met exactly that as $7,805 becoming $850 between two tabs
 * (2026-08-24). These tests pin that the shortfall is STATED rather than
 * silently subtracted, because it is the number a human reads before approving
 * a payout.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { HiddenCampaignDisclosure } from "@/components/dashboard/HiddenCampaignDisclosure";

describe("HiddenCampaignDisclosure", () => {
  it("says how many campaigns another organisation owns", () => {
    render(<HiddenCampaignDisclosure count={2} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent("2 campaigns owned by another organisation");
    expect(note).toHaveTextContent("are excluded from these totals");
  });

  it("reads naturally for a single hidden campaign", () => {
    render(<HiddenCampaignDisclosure count={1} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent("1 campaign owned by another organisation");
    expect(note).toHaveTextContent("is excluded from these totals");
  });

  it("renders NOTHING when nothing is hidden — no reassurance a self-session did not ask for", () => {
    render(<HiddenCampaignDisclosure count={0} />);

    expect(
      screen.queryByTestId("hidden-campaign-disclosure"),
    ).not.toBeInTheDocument();
  });

  it("stays silent on a missing or nonsense count rather than claiming something", () => {
    const { rerender } = render(
      <HiddenCampaignDisclosure count={undefined as unknown as number} />,
    );
    expect(
      screen.queryByTestId("hidden-campaign-disclosure"),
    ).not.toBeInTheDocument();

    rerender(<HiddenCampaignDisclosure count={-3} />);
    expect(
      screen.queryByTestId("hidden-campaign-disclosure"),
    ).not.toBeInTheDocument();
  });
});
