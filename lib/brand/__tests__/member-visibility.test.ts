import { describe, it, expect } from "vitest";
import { memberVisibleAccountWhere } from "@/lib/brand/member-visibility";

describe("memberVisibleAccountWhere", () => {
  it("requires a live account attached to this brand or a personal campaign", () => {
    expect(memberVisibleAccountWhere("creator-1", "brand-1")).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      OR: [
        { campaign: { brandId: "brand-1" } },
        { campaign: { brandId: null } },
      ],
    });
  });

  it("does not include campaignId-null orphans", () => {
    const where = memberVisibleAccountWhere("creator-1", "brand-1");
    expect(JSON.stringify(where)).not.toContain('"campaignId":null');
  });
});
