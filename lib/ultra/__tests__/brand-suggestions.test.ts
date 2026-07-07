import { describe, it, expect } from "vitest";
import { rankBrandSuggestions } from "@/lib/ultra/brand-suggestions";

describe("rankBrandSuggestions", () => {
  it("ranks brands by campaign-name overlap with creator campaigns", () => {
    const ranked = rankBrandSuggestions(
      ["Glow Skincare UGC"],
      [
        {
          brandId: "b1",
          brandName: "Unrelated Co",
          email: "a@x.com",
          campaignNames: ["Fitness App"],
        },
        {
          brandId: "b2",
          brandName: "Glow Skincare",
          email: "b@x.com",
          campaignNames: ["Glow Skincare Launch"],
        },
      ],
    );
    expect(ranked[0]?.brandId).toBe("b2");
    expect(ranked[0]?.score).toBeGreaterThanOrEqual(0.5);
  });

  it("returns empty when creator has no campaigns", () => {
    expect(rankBrandSuggestions([], [])).toEqual([]);
  });
});
