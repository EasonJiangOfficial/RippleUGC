/**
 * Unit tests for lib/approval/gate.ts — the Auto Feedback "needs approval?"
 * gate. This is the single brand-only decision; it MUST fail closed and MUST
 * reuse isBrandSponsoredCampaign so own/community campaigns can never hold a
 * post.
 *
 * Covers test-matrix U-1, EDGE-1, EDGE-2, EDGE-3.
 */
import { describe, it, expect } from "vitest";
import { postNeedsApproval } from "@/lib/approval/gate";

const BRAND = { orgType: "BRAND" } as const;
const COMMUNITY = { orgType: "COMMUNITY" } as const;

describe("postNeedsApproval — brand-sponsored + force-enable", () => {
  it("brand campaign with requireApproval + a mode ⇒ true", () => {
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        brand: BRAND,
        requireApproval: true,
        approvalMode: "ON_SITE",
      }),
    ).toBe(true);
  });

  it("brand campaign, DISCORD mode ⇒ true", () => {
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        brand: BRAND,
        requireApproval: true,
        approvalMode: "DISCORD",
      }),
    ).toBe(true);
  });
});

describe("postNeedsApproval — NOT held (publishes normally)", () => {
  it("requireApproval OFF ⇒ false even with a mode set", () => {
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        brand: BRAND,
        requireApproval: false,
        approvalMode: "DISCORD",
      }),
    ).toBe(false);
  });

  it("approvalMode NONE ⇒ false even with requireApproval on", () => {
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        brand: BRAND,
        requireApproval: true,
        approvalMode: "NONE",
      }),
    ).toBe(false);
  });
});

describe("postNeedsApproval — EDGE-1: own campaign (brandId null)", () => {
  it("NEVER holds an own campaign, even with a stale approvalMode/requireApproval", () => {
    expect(
      postNeedsApproval({
        brandId: null,
        brand: null,
        requireApproval: true,
        approvalMode: "DISCORD",
      }),
    ).toBe(false);
  });
});

describe("postNeedsApproval — EDGE-2: community org", () => {
  it("NEVER holds a community-org campaign, even with stale approval config", () => {
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        brand: COMMUNITY,
        requireApproval: true,
        approvalMode: "DISCORD",
      }),
    ).toBe(false);
  });
});

describe("postNeedsApproval — EDGE-3: fail-closed when orgType omitted", () => {
  it("a query that forgot to select brand.orgType routes to SCHEDULED (false)", () => {
    // brand relation present but orgType not loaded — isBrandSponsoredCampaign
    // fails closed, so the gate must NOT hold the post.
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        brand: {},
        requireApproval: true,
        approvalMode: "DISCORD",
      }),
    ).toBe(false);
  });

  it("brand relation entirely missing ⇒ false (fail-closed)", () => {
    expect(
      postNeedsApproval({
        brandId: "brand-1",
        requireApproval: true,
        approvalMode: "DISCORD",
      } as never),
    ).toBe(false);
  });
});

describe("postNeedsApproval — null/undefined campaign", () => {
  it("null ⇒ false", () => {
    expect(postNeedsApproval(null)).toBe(false);
  });
  it("undefined ⇒ false", () => {
    expect(postNeedsApproval(undefined)).toBe(false);
  });
});
