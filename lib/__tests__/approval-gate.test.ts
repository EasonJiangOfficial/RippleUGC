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

// ───────────────────────────────────────────────────────────────────────────
// CREATOR self-hold branch (2026-07-30). Every case above still passes
// VERBATIM and none of them was edited — that is the proof the second
// argument is genuinely optional and no existing caller changed behaviour.
// ───────────────────────────────────────────────────────────────────────────

describe("postNeedsApproval — CREATOR self-hold", () => {
  it("own campaign (brandId null) + creatorRequireApproval:true ⇒ HELD", () => {
    expect(
      postNeedsApproval(
        {
          brandId: null,
          brand: null,
          requireApproval: false,
          approvalMode: "NONE",
        },
        { creatorRequireApproval: true },
      ),
    ).toBe(true);
  });

  it("no campaign at all + creatorRequireApproval:true ⇒ HELD", () => {
    expect(postNeedsApproval(null, { creatorRequireApproval: true })).toBe(true);
  });

  it("own campaign + creatorRequireApproval:false ⇒ false", () => {
    expect(
      postNeedsApproval(
        { brandId: null, brand: null },
        { creatorRequireApproval: false },
      ),
    ).toBe(false);
  });

  it("own campaign + creatorRequireApproval null (the column's default state) ⇒ false", () => {
    expect(
      postNeedsApproval(
        { brandId: null, brand: null },
        { creatorRequireApproval: null },
      ),
    ).toBe(false);
  });

  it("own campaign + an EMPTY post object ⇒ false (only an explicit true holds)", () => {
    expect(postNeedsApproval({ brandId: null, brand: null }, {})).toBe(false);
  });
});

describe("postNeedsApproval — the BRAND branch still wins outright", () => {
  it("brand approval ON + creatorRequireApproval:false ⇒ STILL HELD (creator can't opt out)", () => {
    expect(
      postNeedsApproval(
        {
          brandId: "brand-1",
          brand: BRAND,
          requireApproval: true,
          approvalMode: "ON_SITE",
        },
        { creatorRequireApproval: false },
      ),
    ).toBe(true);
  });

  it("brand approval OFF + creatorRequireApproval:true ⇒ false (brand owns the campaign; creator flag is inert)", () => {
    expect(
      postNeedsApproval(
        {
          brandId: "brand-1",
          brand: BRAND,
          requireApproval: false,
          approvalMode: "NONE",
        },
        { creatorRequireApproval: true },
      ),
    ).toBe(false);
  });
});

describe("postNeedsApproval — CREATOR branch stays FAIL-CLOSED", () => {
  it("COMMUNITY campaign + creatorRequireApproval:true ⇒ false (brandId is set)", () => {
    expect(
      postNeedsApproval(
        {
          brandId: "brand-1",
          brand: COMMUNITY,
          requireApproval: false,
          approvalMode: "NONE",
        },
        { creatorRequireApproval: true },
      ),
    ).toBe(false);
  });

  it("EDGE-3 variant: orgType omitted + creatorRequireApproval:true ⇒ STILL false", () => {
    // isBrandSponsoredCampaign fails closed, so this falls THROUGH to the
    // creator branch — where the `brandId != null` guard refuses. The orgType
    // trap must not become a way for a creator flag to hold a brand's post.
    expect(
      postNeedsApproval(
        {
          brandId: "brand-1",
          brand: {},
          requireApproval: true,
          approvalMode: "DISCORD",
        },
        { creatorRequireApproval: true },
      ),
    ).toBe(false);
  });

  it("STALE brand-era config on an UN-LINKED campaign + creatorRequireApproval:true ⇒ true, and via the CREATOR column only", () => {
    // lib/remove-creator.ts and the admin un-link route both null `brandId`
    // while leaving requireApproval/approvalMode set. The creator branch reads
    // a DIFFERENT column, so this row is held because the creator asked — not
    // because of the stale brand config. The paired assertion below is what
    // proves that: same stale campaign, no creator flag, NOT held.
    const staleUnlinked = {
      brandId: null,
      brand: null,
      requireApproval: true,
      approvalMode: "DISCORD",
    };
    expect(
      postNeedsApproval(staleUnlinked, { creatorRequireApproval: true }),
    ).toBe(true);
    expect(postNeedsApproval(staleUnlinked)).toBe(false);
    expect(
      postNeedsApproval(staleUnlinked, { creatorRequireApproval: false }),
    ).toBe(false);
  });
});
