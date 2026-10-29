/**
 * Video Inspiration picker options are campaigns, not communities.
 */
import { describe, it, expect } from "vitest";
import {
  inspirationCampaignOptions,
  inspirationDealLabel,
  isCommunityCampaignRow,
} from "@/lib/inspiration/campaign-selector";

const own = { id: "camp-a", name: "Summer drops", brand: null };
const brand = {
  id: "camp-brand",
  name: "Lift Off",
  brand: { orgType: "BRAND" as const },
};
const community = {
  id: "camp-community",
  name: "Creator Catalyst UGC Program",
  brand: { orgType: "COMMUNITY" as const },
};

describe("isCommunityCampaignRow", () => {
  it("flags COMMUNITY-org rows (the UGC Program)", () => {
    expect(isCommunityCampaignRow(community)).toBe(true);
  });

  it("keeps personal campaigns and partnered brand campaigns", () => {
    expect(isCommunityCampaignRow(own)).toBe(false);
    expect(isCommunityCampaignRow(brand)).toBe(false);
  });
});

describe("inspirationCampaignOptions", () => {
  it("returns campaign id+name and drops the community / UGC Program", () => {
    const options = inspirationCampaignOptions([community, own, brand]);
    expect(options).toEqual([
      { id: "camp-a", name: "Summer drops" },
      { id: "camp-brand", name: "Lift Off" },
    ]);
    expect(options.map((o) => o.name)).not.toContain(
      "Creator Catalyst UGC Program",
    );
  });

  it("returns [] when there are no campaigns (empty picker, not a community picker)", () => {
    expect(inspirationCampaignOptions([])).toEqual([]);
    expect(inspirationCampaignOptions(null)).toEqual([]);
    expect(inspirationCampaignOptions(undefined)).toEqual([]);
  });

  it("does not treat a community-only member campaign as an option for campaign A", () => {
    const campaignA = { id: "camp-a", name: "Campaign A", brand: null };
    const communityOnly = {
      id: "community-replica",
      name: "Creator Catalyst UGC Program",
      brand: { orgType: "COMMUNITY" as const },
    };
    const options = inspirationCampaignOptions([communityOnly, campaignA]);
    expect(options).toEqual([{ id: "camp-a", name: "Campaign A" }]);
    expect(options.some((o) => o.id === "community-replica")).toBe(false);
  });

  it("labels an own brand deal by the brand org's name when brandName is unset", () => {
    const row = { id: "r", name: "Glow", brand: { orgType: "BRAND", brandName: null, name: "Acme Inc" } };
    expect(inspirationCampaignOptions([row])).toEqual([{ id: "r", name: "Acme Inc · Glow" }]);
    const both = { id: "r2", name: "Glow", brand: { orgType: "BRAND", brandName: "Acme", name: "Acme Inc" } };
    expect(inspirationCampaignOptions([both])).toEqual([{ id: "r2", name: "Acme · Glow" }]);
  });
});

describe("inspirationDealLabel", () => {
  it("drops the prefix only when the name starts with the brand as a whole word", () => {
    expect(inspirationDealLabel("Speechify UGC", "Speechify")).toBe("Speechify UGC");
    expect(inspirationDealLabel("speechify", "Speechify")).toBe("speechify");
    expect(inspirationDealLabel("Acme: launch", "Acme")).toBe("Acme: launch");
  });

  it("keeps the prefix when the brand is only a substring, so short brands cannot collapse labels", () => {
    expect(inspirationDealLabel("Uplift", "Lift")).toBe("Lift · Uplift");
    expect(inspirationDealLabel("Liftoff", "Lift")).toBe("Lift · Liftoff");
    expect(inspirationDealLabel("Glow by Acme", "Acme")).toBe("Acme · Glow by Acme");
  });

  it("returns the bare name with no brand", () => {
    expect(inspirationDealLabel("Glow", null)).toBe("Glow");
    expect(inspirationDealLabel("Glow", "  ")).toBe("Glow");
  });
});
