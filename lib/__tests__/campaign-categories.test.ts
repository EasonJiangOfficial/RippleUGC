/**
 * Unit tests for lib/campaign-categories.ts — the pure categorization that
 * splits a creator's flat campaign list into three on-page sections:
 *
 *   own            → no external brand (brandId null / no brand)
 *   communities    → owning brand orgType === "COMMUNITY"
 *   partneredBrands → owning brand is a regular (non-community) brand
 *
 * Pure node-env test (no Prisma, no DOM): the helper only reads plain fields.
 */
import { describe, it, expect } from "vitest";
import {
  categorizeCampaigns,
  excludeCommunityCampaigns,
  isCommunityCampaign,
  isPartneredBrandCampaign,
  isOwnCampaign,
  type CategorizableCampaign,
} from "@/lib/campaign-categories";

// Tiny factory keeping each fixture to just the fields the helper inspects.
function makeCampaign(
  overrides: Partial<CategorizableCampaign> & { id?: string } = {},
): CategorizableCampaign & { id: string } {
  return {
    id: overrides.id ?? "c1",
    brandId: overrides.brandId ?? null,
    brand: overrides.brand ?? null,
  };
}

const ownCampaign = makeCampaign({ id: "own", brandId: null, brand: null });
const communityCampaign = makeCampaign({
  id: "community",
  brandId: "brand-community",
  brand: { orgType: "COMMUNITY" },
});
const partnerCampaign = makeCampaign({
  id: "partner",
  brandId: "brand-regular",
  brand: { orgType: "BRAND" },
});

describe("categorizeCampaigns", () => {
  it("buckets an own campaign (no brand) into `own`", () => {
    const result = categorizeCampaigns([ownCampaign]);
    expect(result.own.map((c) => c.id)).toEqual(["own"]);
    expect(result.communities).toEqual([]);
    expect(result.partneredBrands).toEqual([]);
  });

  it("buckets a COMMUNITY-brand campaign into `communities`", () => {
    const result = categorizeCampaigns([communityCampaign]);
    expect(result.communities.map((c) => c.id)).toEqual(["community"]);
    expect(result.own).toEqual([]);
    expect(result.partneredBrands).toEqual([]);
  });

  it("buckets a regular-brand campaign into `partneredBrands`", () => {
    const result = categorizeCampaigns([partnerCampaign]);
    expect(result.partneredBrands.map((c) => c.id)).toEqual(["partner"]);
    expect(result.own).toEqual([]);
    expect(result.communities).toEqual([]);
  });

  it("splits a mixed list into all three buckets correctly", () => {
    const result = categorizeCampaigns([
      ownCampaign,
      communityCampaign,
      partnerCampaign,
    ]);
    expect(result.own.map((c) => c.id)).toEqual(["own"]);
    expect(result.communities.map((c) => c.id)).toEqual(["community"]);
    expect(result.partneredBrands.map((c) => c.id)).toEqual(["partner"]);
  });

  it("preserves input order within each bucket", () => {
    const a = makeCampaign({ id: "a", brandId: null, brand: null });
    const b = makeCampaign({ id: "b", brandId: null, brand: null });
    const c = makeCampaign({ id: "c", brandId: null, brand: null });
    const result = categorizeCampaigns([c, a, b]);
    expect(result.own.map((x) => x.id)).toEqual(["c", "a", "b"]);
  });

  it("treats a brand link with a missing orgType as a partner brand", () => {
    // Older API payloads carried brand without orgType. A brand link without
    // the COMMUNITY discriminator is a regular partner brand, not own/community.
    const legacy = makeCampaign({
      id: "legacy",
      brandId: "brand-x",
      brand: {} as CategorizableCampaign["brand"],
    });
    const result = categorizeCampaigns([legacy]);
    expect(result.partneredBrands.map((c) => c.id)).toEqual(["legacy"]);
    expect(result.own).toEqual([]);
    expect(result.communities).toEqual([]);
  });

  it("treats a brandId set but null brand object as a partner brand", () => {
    // Defensive: brandId present but brand not joined → still external/partner.
    const onlyId = makeCampaign({ id: "id-only", brandId: "brand-y", brand: null });
    const result = categorizeCampaigns([onlyId]);
    expect(result.partneredBrands.map((c) => c.id)).toEqual(["id-only"]);
  });

  it("treats explicit null orgType on the brand as a partner brand", () => {
    const nullOrg = makeCampaign({
      id: "null-org",
      brandId: "brand-z",
      brand: { orgType: null },
    });
    const result = categorizeCampaigns([nullOrg]);
    expect(result.partneredBrands.map((c) => c.id)).toEqual(["null-org"]);
  });

  it("returns empty buckets for an empty list", () => {
    const result = categorizeCampaigns([]);
    expect(result).toEqual({ own: [], communities: [], partneredBrands: [] });
  });

  it("does not mutate the input array", () => {
    const input = [ownCampaign, communityCampaign, partnerCampaign];
    const snapshot = [...input];
    categorizeCampaigns(input);
    expect(input).toEqual(snapshot);
  });

  it("returns new arrays, never aliasing the input", () => {
    const input = [ownCampaign];
    const result = categorizeCampaigns(input);
    expect(result.own).not.toBe(input);
  });
});

describe("excludeCommunityCampaigns (Post Planner postable-campaign picker)", () => {
  it("drops community campaigns, keeps own + partnered-brand", () => {
    const result = excludeCommunityCampaigns([
      ownCampaign,
      communityCampaign,
      partnerCampaign,
    ]);
    // The community must NOT appear in the planner's "Campaign" picker.
    expect(result.map((c) => c.id)).toEqual(["own", "partner"]);
    expect(result.some((c) => c.id === "community")).toBe(false);
  });

  it("excludes a community even when it is the only entry", () => {
    const result = excludeCommunityCampaigns([communityCampaign]);
    expect(result).toEqual([]);
  });

  it("keeps own and partner campaigns untouched when no community is present", () => {
    const result = excludeCommunityCampaigns([ownCampaign, partnerCampaign]);
    expect(result.map((c) => c.id)).toEqual(["own", "partner"]);
  });

  it("preserves input order of the kept campaigns", () => {
    const result = excludeCommunityCampaigns([
      partnerCampaign,
      communityCampaign,
      ownCampaign,
    ]);
    expect(result.map((c) => c.id)).toEqual(["partner", "own"]);
  });

  it("keeps a legacy brand link with missing orgType (treated as postable partner)", () => {
    const legacy = makeCampaign({
      id: "legacy",
      brandId: "brand-x",
      brand: {} as CategorizableCampaign["brand"],
    });
    const result = excludeCommunityCampaigns([legacy, communityCampaign]);
    expect(result.map((c) => c.id)).toEqual(["legacy"]);
  });

  it("returns a new array and does not mutate the input", () => {
    const input = [ownCampaign, communityCampaign, partnerCampaign];
    const snapshot = [...input];
    const result = excludeCommunityCampaigns(input);
    expect(result).not.toBe(input);
    expect(input).toEqual(snapshot);
  });

  it("returns an empty array for an empty list", () => {
    expect(excludeCommunityCampaigns([])).toEqual([]);
  });
});

describe("predicate helpers", () => {
  it("isCommunityCampaign is true only for COMMUNITY brands", () => {
    expect(isCommunityCampaign(communityCampaign)).toBe(true);
    expect(isCommunityCampaign(partnerCampaign)).toBe(false);
    expect(isCommunityCampaign(ownCampaign)).toBe(false);
  });

  it("isPartneredBrandCampaign is true only for non-community brand links", () => {
    expect(isPartneredBrandCampaign(partnerCampaign)).toBe(true);
    expect(isPartneredBrandCampaign(communityCampaign)).toBe(false);
    expect(isPartneredBrandCampaign(ownCampaign)).toBe(false);
  });

  it("isOwnCampaign is true only when there is no brand at all", () => {
    expect(isOwnCampaign(ownCampaign)).toBe(true);
    expect(isOwnCampaign(communityCampaign)).toBe(false);
    expect(isOwnCampaign(partnerCampaign)).toBe(false);
  });

  it("the three predicates are mutually exclusive and exhaustive", () => {
    for (const c of [ownCampaign, communityCampaign, partnerCampaign]) {
      const flags = [
        isOwnCampaign(c),
        isCommunityCampaign(c),
        isPartneredBrandCampaign(c),
      ];
      expect(flags.filter(Boolean)).toHaveLength(1);
    }
  });
});
