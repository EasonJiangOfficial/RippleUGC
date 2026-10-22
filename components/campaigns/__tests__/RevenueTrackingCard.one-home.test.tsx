// @vitest-environment jsdom
/**
 * The breakdown's "Total Earned" row stays (restored 2026-10-22 after review
 * UI-8 removed it). The owner's 2026-10-20 one-home rule ("dont have ui
 * repeating same info multiple times") does not cover it: the deal page's
 * Earnings tile defaults to "This month", so the lifetime total matches the
 * tile only after a user picks "All time".
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RevenueTrackingSection } from "../RevenueTrackingCard";
import { DEAL_PAY_TALL, TIER_SUMMARY_EARNING } from "@/e2e/visual/fixtures/deal-revenue";

describe("RevenueTrackingSection", () => {
  it("lists the breakdown rows and closes them with the lifetime Total Earned", () => {
    render(
      <RevenueTrackingSection
        campaignId="camp-1"
        brandControlled={false}
        brandLabel="Brand"
        editingRevenue={false}
        onStartEditing={() => {}}
        onCancelEditing={() => {}}
        savingRevenue={false}
        onSubmit={() => {}}
        payFormKey="view"
        payFormInitial={DEAL_PAY_TALL}
        videoCount={12}
        tierSummary={TIER_SUMMARY_EARNING}
        payPerVideo={25}
        cpmRateVal={2}
        cpmViewUnitVal={1000}
        grandTotal={374.5}
        retainerPerCycle={0}
      />,
    );
    const breakdown = screen.getByTestId("earnings-breakdown");
    expect(breakdown).toHaveTextContent("$150.00");
    expect(breakdown).toHaveTextContent("$84.50");
    const label = screen.getByText("Total Earned");
    expect(label.parentElement).toHaveTextContent("$374.50");
  });
});
