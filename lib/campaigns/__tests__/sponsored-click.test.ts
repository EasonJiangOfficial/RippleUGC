import { describe, it, expect } from "vitest";
import { isSponsoredCampaignCard } from "../sponsored-click";

describe("isSponsoredCampaignCard", () => {
  it("true for partnered brand campaigns", () => {
    expect(
      isSponsoredCampaignCard({
        brandId: "brand-1",
        brand: { orgType: "BRAND" },
      }),
    ).toBe(true);
  });

  it("false for community programs and own campaigns", () => {
    expect(
      isSponsoredCampaignCard({
        brandId: "comm-1",
        brand: { orgType: "COMMUNITY" },
      }),
    ).toBe(false);
    expect(isSponsoredCampaignCard({ brandId: null, brand: null })).toBe(false);
  });
});
