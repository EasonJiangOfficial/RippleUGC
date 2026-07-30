/**
 * Unit contract for the account-visibility lenses (lib/brand/member-visibility
 * .ts). These are pure `where`-builders, so the shapes ARE the behaviour.
 *
 * The clause every assertion here exists to protect is `{ campaignId: null }`.
 * #1155 deleted it on the theory that a campaign-less account is an "orphan";
 * measured read-only against production that predicate matched 53 LIVE accounts
 * carrying 1,662 posts and blanked five current members' detail pages (Jeremy
 * Breaux: 355 synced posts → 0 views / 0 videos / empty charts). A NULL FK does
 * not match a `campaign` relation filter, so the surviving `{ campaign: {
 * brandId: null } }` clause could not cover those rows.
 *
 * Selection behaviour (which rows a predicate actually returns) is covered by
 * the route-level tests that EVALUATE these wheres against a fixture universe —
 * see app/api/brand/creators/[id]/__tests__/orphan-account-lens.test.ts and
 * app/api/community/creators/__tests__/orphan-roster-parity.test.ts.
 */
import { describe, it, expect } from "vitest";
import {
  memberVisibleAccountWhere,
  memberPayableAccountWhere,
  memberDisplayOnlyAccountWhere,
  orgVisibleAccountWhere,
  orgCanonicalAccountWhere,
} from "@/lib/brand/member-visibility";

describe("memberVisibleAccountWhere (brand DISPLAY lens)", () => {
  it("admits this brand's campaigns, the member's unattached accounts, and personal campaigns", () => {
    expect(memberVisibleAccountWhere("creator-1", "brand-1")).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      OR: [
        { campaign: { brandId: "brand-1" } },
        { campaignId: null },
        { campaign: { brandId: null } },
      ],
    });
  });

  it("keeps the campaignId-null clause a NULL FK needs (the #1155 blackout)", () => {
    const where = memberVisibleAccountWhere("creator-1", "brand-1");
    // Not a shape assertion: this is the specific clause whose removal blanked
    // five members' pages. `{ campaign: { brandId: null } }` cannot stand in for
    // it — Prisma cannot traverse a null to-one relation.
    expect(where.OR).toContainEqual({ campaignId: null });
  });

  it("never admits another brand's campaign accounts (#244) — structurally", () => {
    const clauses = memberVisibleAccountWhere("creator-1", "brand-1")
      .OR as Record<string, unknown>[];
    // Every clause either pins THIS brand or requires no brand at all; none can
    // ever match a row whose campaign belongs to a different brand.
    for (const clause of clauses) {
      const campaign = clause.campaign as { brandId?: unknown } | undefined;
      if (campaign) {
        expect([null, "brand-1"]).toContain(campaign.brandId);
      } else {
        expect(clause).toEqual({ campaignId: null });
      }
    }
  });

  it("always requires a LIVE account (soft-disconnected IS an orphan)", () => {
    expect(memberVisibleAccountWhere("c", "b").disconnectedAt).toBeNull();
    expect(memberPayableAccountWhere("c", "b").disconnectedAt).toBeNull();
    expect(memberDisplayOnlyAccountWhere("c", "b").disconnectedAt).toBeNull();
    expect(orgCanonicalAccountWhere("c").disconnectedAt).toBeNull();
  });
});

describe("the payable / display-only PARTITION", () => {
  it("payable is exactly the brand-campaign clause", () => {
    expect(memberPayableAccountWhere("creator-1", "brand-1")).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      campaign: { brandId: "brand-1" },
    });
  });

  it("display-only is exactly the visible lens MINUS the payable clause", () => {
    expect(memberDisplayOnlyAccountWhere("creator-1", "brand-1")).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      OR: [{ campaignId: null }, { campaign: { brandId: null } }],
    });
  });

  it("payable ∪ display-only reconstructs the visible lens (no row lost, none double-counted)", () => {
    const visible = memberVisibleAccountWhere("creator-1", "brand-1");
    const payable = memberPayableAccountWhere("creator-1", "brand-1");
    const displayOnly = memberDisplayOnlyAccountWhere("creator-1", "brand-1");

    // The union of the two halves' clause sets IS the visible lens' clause set,
    // in order. This is what keeps the videos LEDGER (which reads the two halves
    // separately, to mark one $0) selecting the same post set the KPI/chart
    // routes aggregate from the whole lens — the #1155 self-contradiction.
    expect([
      { campaign: payable.campaign },
      ...(displayOnly.OR as unknown[]),
    ]).toEqual(visible.OR);
  });
});

describe("orgVisibleAccountWhere (shared brand/community entry point)", () => {
  it("BRAND matches the named brand lens", () => {
    expect(
      orgVisibleAccountWhere("creator-1", { id: "brand-1", orgType: "BRAND" }),
    ).toEqual(memberVisibleAccountWhere("creator-1", "brand-1"));
  });

  it("COMMUNITY is every live account of the member — no campaign predicate at all", () => {
    expect(
      orgVisibleAccountWhere("creator-1", {
        id: "community-1",
        orgType: "COMMUNITY",
      }),
    ).toEqual({ userId: "creator-1", disconnectedAt: null });
  });

  it("takes many creators as an `in` set (the roster read)", () => {
    expect(
      orgVisibleAccountWhere(["creator-1", "creator-2"], {
        id: "community-1",
        orgType: "COMMUNITY",
      }),
    ).toEqual({
      userId: { in: ["creator-1", "creator-2"] },
      disconnectedAt: null,
    });
  });

  it("treats an unknown/null orgType as the community lens (orgType is nullable)", () => {
    expect(
      orgVisibleAccountWhere("creator-1", { id: "x", orgType: null }),
    ).toEqual({ userId: "creator-1", disconnectedAt: null });
  });
});

describe("orgCanonicalAccountWhere (money-adjacent rollup lens)", () => {
  it("scoped to a brand: pinned to that brand's campaigns, no display-only rows", () => {
    expect(orgCanonicalAccountWhere(["c1", "c2"], "brand-1")).toEqual({
      userId: { in: ["c1", "c2"] },
      disconnectedAt: null,
      campaign: { brandId: "brand-1" },
    });
  });

  it("unscoped (community): every live account, campaign-less ones included", () => {
    expect(orgCanonicalAccountWhere(["c1"])).toEqual({
      userId: { in: ["c1"] },
      disconnectedAt: null,
    });
    // The clause that #1155 would have added here must NOT be present.
    expect(JSON.stringify(orgCanonicalAccountWhere(["c1"]))).not.toContain(
      "campaignId",
    );
  });

  it("is the exact predicate the community surfaces used to hand-copy", () => {
    // lib/brand-view-stats.ts / lib/brand/overview.ts /
    // lib/community/dashboard/{content,latest-posts}.ts /
    // worker/creator-trend-alerts.ts each built this by hand; drift between
    // those copies is how #1155 reached four surfaces and missed three.
    expect(orgCanonicalAccountWhere(["c1"], undefined)).toEqual({
      userId: { in: ["c1"] },
      disconnectedAt: null,
    });
  });
});
