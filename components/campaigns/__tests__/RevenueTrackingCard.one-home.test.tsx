// @vitest-environment jsdom
/**
 * Review UI-8 (2026-10-22), under the owner's 2026-10-20 rule "dont have ui
 * repeating same info multiple times". The breakdown's "Total Earned" row was
 * the same `grandTotal` the deal page's Earnings tile shows on "All time", so
 * one figure had two homes. The breakdown keeps its rows; the lifetime total
 * lives on the tile.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RevenueTrackingSection } from "../RevenueTrackingCard";
import { DEAL_PAY_TALL, TIER_SUMMARY_EARNING } from "@/e2e/visual/fixtures/deal-revenue";

describe("RevenueTrackingSection", () => {
  it("lists the breakdown rows and does not repeat the lifetime total", () => {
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
        retainerPerCycle={0}
      />,
    );
    const breakdown = screen.getByTestId("earnings-breakdown");
    expect(breakdown).toHaveTextContent("$150.00");
    expect(breakdown).toHaveTextContent("$84.50");
    expect(screen.queryByText("Total Earned")).toBeNull();
  });
});
