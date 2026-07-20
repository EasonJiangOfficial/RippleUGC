/**
 * brand-approval-carry — the shared predicate + field extractors BOTH join
 * paths (finish-join-campaign.ts, join-campaign.ts) use (task #53, owner
 * 2026-07-18: "Approval before posting should only be on brand Campaigns").
 * Pure-function unit tests (no Prisma mocking): the carry condition mirrors
 * isBrandSponsoredCampaign (lib/posts/warmup-gate.ts) — brand-sponsored ⇔
 * brandId != null AND brand.orgType !== "COMMUNITY", FAIL CLOSED when
 * brand.orgType isn't loaded.
 *
 * Also pins the GATE-INTEGRATION requirement: a replica that received the
 * carry must make postNeedsApproval() (lib/approval/gate.ts) return true;
 * a replica that did NOT receive the carry (standalone) must return false.
 */
import { describe, expect, it } from "vitest";
import {
  getBrandApprovalCarryFields,
  getBrandApprovalRelinkFields,
  type BrandApprovalCarryMaster,
} from "@/lib/campaign/brand-approval-carry";
import { postNeedsApproval } from "@/lib/approval/gate";

const BRAND_MASTER: BrandApprovalCarryMaster = {
  brandId: "brand-1",
  brand: { orgType: "BRAND" },
  requireApproval: true,
  approvalMode: "ON_SITE",
  postIntervalMin: 90,
};

const COMMUNITY_MASTER: BrandApprovalCarryMaster = {
  brandId: "community-org-1",
  brand: { orgType: "COMMUNITY" },
  requireApproval: true, // stale/irrelevant value on a community row
  approvalMode: "SLACK",
  postIntervalMin: 45,
};

const STANDALONE_MASTER: BrandApprovalCarryMaster = {
  brandId: null,
  brand: null,
  requireApproval: true, // stale/irrelevant value on a standalone row
  approvalMode: "DISCORD",
  postIntervalMin: 60,
};

const ORG_TYPE_UNLOADED_MASTER: BrandApprovalCarryMaster = {
  brandId: "brand-1",
  brand: undefined, // fetch forgot to select/include brand.orgType
  requireApproval: true,
  approvalMode: "ON_SITE",
  postIntervalMin: 90,
};

describe("getBrandApprovalCarryFields (CREATE-path)", () => {
  it("brand master (orgType BRAND) → returns the three fields copied EXACTLY from the master", () => {
    expect(getBrandApprovalCarryFields(BRAND_MASTER)).toEqual({
      requireApproval: true,
      approvalMode: "ON_SITE",
      postIntervalMin: 90,
    });
  });

  it("standalone master (brandId null) → null (carry NOTHING)", () => {
    expect(getBrandApprovalCarryFields(STANDALONE_MASTER)).toBeNull();
  });

  it("COMMUNITY-org master → null (carry NOTHING) even though requireApproval/approvalMode are truthy on the row", () => {
    expect(getBrandApprovalCarryFields(COMMUNITY_MASTER)).toBeNull();
  });

  it("orgType not loaded (brand undefined) → null, FAIL CLOSED — never a false-positive carry", () => {
    expect(getBrandApprovalCarryFields(ORG_TYPE_UNLOADED_MASTER)).toBeNull();
  });

  it("orgType explicitly null (brand relation present but orgType missing) → null, FAIL CLOSED", () => {
    expect(
      getBrandApprovalCarryFields({
        brandId: "brand-1",
        brand: { orgType: null },
        requireApproval: true,
        approvalMode: "ON_SITE",
        postIntervalMin: 90,
      }),
    ).toBeNull();
  });

  it("brand master with a NULL master postIntervalMin → carries null verbatim (unconditional on CREATE)", () => {
    expect(
      getBrandApprovalCarryFields({ ...BRAND_MASTER, postIntervalMin: null }),
    ).toEqual({
      requireApproval: true,
      approvalMode: "ON_SITE",
      postIntervalMin: null,
    });
  });
});

describe("getBrandApprovalRelinkFields (LINK/UPDATE-path)", () => {
  it("brand master with a non-null postIntervalMin → all three keys present, aligned to the master", () => {
    expect(getBrandApprovalRelinkFields(BRAND_MASTER)).toEqual({
      requireApproval: true,
      approvalMode: "ON_SITE",
      postIntervalMin: 90,
    });
  });

  it("brand master with a NULL postIntervalMin → requireApproval/approvalMode present, postIntervalMin KEY OMITTED (never set to null — an admin-customized replica value must survive)", () => {
    const result = getBrandApprovalRelinkFields({
      ...BRAND_MASTER,
      postIntervalMin: null,
    });
    expect(result).toEqual({ requireApproval: true, approvalMode: "ON_SITE" });
    expect(result && "postIntervalMin" in result).toBe(false);
  });

  it("standalone master → null (no fields to align)", () => {
    expect(getBrandApprovalRelinkFields(STANDALONE_MASTER)).toBeNull();
  });

  it("COMMUNITY-org master → null (no fields to align)", () => {
    expect(getBrandApprovalRelinkFields(COMMUNITY_MASTER)).toBeNull();
  });

  it("orgType not loaded → null, FAIL CLOSED", () => {
    expect(getBrandApprovalRelinkFields(ORG_TYPE_UNLOADED_MASTER)).toBeNull();
  });
});

describe("gate integration — a carried replica actually needs approval; a non-carried one never does", () => {
  it("a replica that received the BRAND carry (requireApproval=true, approvalMode=ON_SITE) → postNeedsApproval() true", () => {
    const carry = getBrandApprovalCarryFields(BRAND_MASTER);
    expect(carry).not.toBeNull();
    // The replica's own fields would be exactly `carry`, plus its own
    // brandId/brand.orgType copied from the master (brandId travels via the
    // existing base copy in both join paths, unconditionally).
    const replica = {
      brandId: BRAND_MASTER.brandId,
      brand: BRAND_MASTER.brand,
      ...carry,
    };
    expect(postNeedsApproval(replica)).toBe(true);
  });

  it("a STANDALONE replica (no carry, schema defaults) → postNeedsApproval() false", () => {
    expect(getBrandApprovalCarryFields(STANDALONE_MASTER)).toBeNull();
    // Schema defaults: requireApproval false, approvalMode "NONE".
    const replica = {
      brandId: null,
      brand: null,
      requireApproval: false,
      approvalMode: "NONE",
    };
    expect(postNeedsApproval(replica)).toBe(false);
  });

  it("a brand replica whose master has requireApproval=false (approval configured but not force-enabled) → postNeedsApproval() false even though it IS brand-sponsored", () => {
    const master: BrandApprovalCarryMaster = {
      brandId: "brand-2",
      brand: { orgType: "BRAND" },
      requireApproval: false,
      approvalMode: "ON_SITE",
      postIntervalMin: null,
    };
    const carry = getBrandApprovalCarryFields(master);
    const replica = { brandId: master.brandId, brand: master.brand, ...carry };
    expect(postNeedsApproval(replica)).toBe(false);
  });
});
