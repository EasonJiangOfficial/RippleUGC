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
  it("says how many UGC Deals another organisation owns", () => {
    render(<HiddenCampaignDisclosure count={2} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent("2 UGC Deals owned by another organisation");
    expect(note).toHaveTextContent("are excluded from these totals");
  });

  it("reads naturally for a single hidden UGC Deal", () => {
    render(<HiddenCampaignDisclosure count={1} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent("1 UGC Deal owned by another organisation");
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

/**
 * BRAND "View as" narrows every tile to that brand's own campaigns (owner,
 * 2026-08-24: *"For BrandView they can only see the brand metrics of the
 * creator but for a community they should be able to see everything"*). That
 * scoping is legitimate; a tile labelled "Videos" that silently means "videos
 * in your campaigns" is not. The campaignless posts a brand cannot see belong
 * to NO campaign, so `count` never counts them — which is why the brand
 * sentence must appear even at 0.
 */
describe("HiddenCampaignDisclosure — BRAND scope", () => {
  it("states the narrowing even when no whole campaign was withheld", () => {
    render(<HiddenCampaignDisclosure count={0} admitsPersonal={false} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent(
      "only this creator's posts in your organisation's UGC Deals",
    );
    expect(note).toHaveTextContent("Their personal posts");
    // At 0 it must not invent a cross-org count.
    expect(note).not.toHaveTextContent("excluded too");
  });

  it("adds the cross-org count when there is one", () => {
    render(<HiddenCampaignDisclosure count={2} admitsPersonal={false} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent(
      "2 UGC Deals owned by another organisation are excluded too",
    );
  });

  it("COMMUNITY scope keeps the everything-but-other-orgs wording", () => {
    render(<HiddenCampaignDisclosure count={2} admitsPersonal={true} />);

    const note = screen.getByTestId("hidden-campaign-disclosure");
    expect(note).toHaveTextContent("2 UGC Deals owned by another organisation");
    // A community sees the creator's personal posts, so it must never claim
    // otherwise.
    expect(note).not.toHaveTextContent("Their personal posts");
  });

  it("a COMMUNITY scope with nothing withheld still says nothing", () => {
    render(<HiddenCampaignDisclosure count={0} admitsPersonal={true} />);

    expect(
      screen.queryByTestId("hidden-campaign-disclosure"),
    ).not.toBeInTheDocument();
  });
});
