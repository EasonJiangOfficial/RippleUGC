/**
 * Pins buildAlertCopy's UNDER_DELIVERY title: no leading "Campaign " noun,
 * for either an actual campaign or a community programme — see the ⚠️
 * comment on the UNDER_DELIVERY case in catalog.ts for why the noun was
 * wrong and was deleted rather than made conditional on org type.
 */
import { describe, it, expect } from "vitest";
import { buildAlertCopy } from "@/lib/alerts/campaign-trends/catalog";

describe("buildAlertCopy (UNDER_DELIVERY)", () => {
  it("has no leading 'Campaign' noun for an ordinary campaign", () => {
    const { title } = buildAlertCopy("UNDER_DELIVERY", {
      campaignName: "Summer Drop",
      publishedCount: 3,
      expectedCount: 14,
      dailyVideos: 2,
    });
    expect(title).toBe("Summer Drop delivered 3 of 14 expected videos this week");
    expect(title.startsWith("Campaign ")).toBe(false);
  });

  it("reads correctly for a community-owned programme (the owner's reported case)", () => {
    const { title } = buildAlertCopy("UNDER_DELIVERY", {
      campaignName: "User Generated Motion UGC Program",
      publishedCount: 0,
      expectedCount: 7,
      dailyVideos: 1,
    });
    expect(title).toBe(
      "User Generated Motion UGC Program delivered 0 of 7 expected videos this week",
    );
  });
});
