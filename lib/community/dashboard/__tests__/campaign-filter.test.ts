import { describe, it, expect } from "vitest";
import {
  readCampaignIdParam,
  withOptionalCampaignId,
} from "@/lib/community/dashboard/campaign-filter";

describe("withOptionalCampaignId", () => {
  it("returns undefined when both args are empty", () => {
    expect(withOptionalCampaignId(undefined, undefined)).toBeUndefined();
    expect(withOptionalCampaignId(undefined, "")).toBeUndefined();
    expect(withOptionalCampaignId(undefined, "   ")).toBeUndefined();
  });

  it("returns a campaignId predicate when only campaignId is set", () => {
    expect(withOptionalCampaignId(undefined, "camp-1")).toEqual({
      campaignId: "camp-1",
    });
  });

  it("ANDs campaignId onto an existing accountWhere (never widens)", () => {
    const base = { campaignId: { not: null } as const };
    expect(withOptionalCampaignId(base, "camp-1")).toEqual({
      AND: [base, { campaignId: "camp-1" }],
    });
  });

  it("trims campaignId whitespace", () => {
    expect(withOptionalCampaignId(undefined, "  camp-1  ")).toEqual({
      campaignId: "camp-1",
    });
  });
});

describe("readCampaignIdParam", () => {
  it("returns undefined for missing/empty", () => {
    expect(readCampaignIdParam(new URLSearchParams())).toBeUndefined();
    expect(
      readCampaignIdParam(new URLSearchParams("campaignId=")),
    ).toBeUndefined();
  });

  it("returns the trimmed campaignId", () => {
    expect(
      readCampaignIdParam(new URLSearchParams("campaignId=camp-9")),
    ).toBe("camp-9");
    expect(
      readCampaignIdParam(new URLSearchParams("campaignId=%20camp-9%20")),
    ).toBe("camp-9");
  });
});
