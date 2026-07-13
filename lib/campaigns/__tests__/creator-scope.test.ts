/**
 * Unit tests for the canonical org-root-vs-creator campaign discriminator
 * (dual-account F1). This predicate is the single gate that keeps a brand org's
 * ROOT program campaign out of the creator surface, so its truth table is
 * load-bearing for a money seam — test every shape exhaustively.
 */
import { describe, it, expect } from "vitest";
import {
  isOrgRootBrandCampaign,
  isCreatorScopedCampaign,
} from "@/lib/campaigns/creator-scope";

const BRAND = "brand-1";
const CREATOR = "creator-1";
const OTHER_BRAND = "brand-2";

describe("isOrgRootBrandCampaign", () => {
  it("is TRUE for a brand org-root program campaign (userId === brandId)", () => {
    expect(isOrgRootBrandCampaign({ userId: BRAND, brandId: BRAND })).toBe(true);
  });

  it("is FALSE for a personal creator campaign (brandId null)", () => {
    expect(isOrgRootBrandCampaign({ userId: CREATOR, brandId: null })).toBe(false);
  });

  it("is FALSE for a personal creator campaign (brandId undefined)", () => {
    // Prisma always returns brandId, but defensive fixtures / partial rows may
    // omit it — a missing brand link must NEVER read as org-root.
    expect(isOrgRootBrandCampaign({ userId: CREATOR, brandId: undefined })).toBe(
      false,
    );
  });

  it("is FALSE for a replica the creator joined in another org (brandId ≠ userId)", () => {
    expect(
      isOrgRootBrandCampaign({ userId: CREATOR, brandId: OTHER_BRAND }),
    ).toBe(false);
  });

  it("is FALSE for a replica an enabled brand owner joined in ANOTHER org", () => {
    // The dual-account owner (userId === BRAND) joins OTHER_BRAND's campaign:
    // userId !== brandId → a real replica, not their own org-root.
    expect(
      isOrgRootBrandCampaign({ userId: BRAND, brandId: OTHER_BRAND }),
    ).toBe(false);
  });

  it("is FALSE when brandId is the empty string (never a real brand id)", () => {
    expect(isOrgRootBrandCampaign({ userId: "", brandId: "" })).toBe(false);
  });
});

describe("isCreatorScopedCampaign (the inverse)", () => {
  it("EXCLUDES the org-root program campaign from the creator surface", () => {
    expect(isCreatorScopedCampaign({ userId: BRAND, brandId: BRAND })).toBe(
      false,
    );
  });

  it("INCLUDES personal campaigns and replicas", () => {
    expect(isCreatorScopedCampaign({ userId: CREATOR, brandId: null })).toBe(
      true,
    );
    expect(
      isCreatorScopedCampaign({ userId: CREATOR, brandId: OTHER_BRAND }),
    ).toBe(true);
  });
});
