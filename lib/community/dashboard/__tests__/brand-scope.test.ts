/**
 * Brand-scope leak guard for the shared org-dashboard aggregation lanes.
 *
 * HIGH-severity cross-brand leak (Codex): the lanes group a member's activity by
 * `userId`, which on the COMMUNITY dashboard is correct (a coach sees a member's
 * activity across ALL their campaigns) but on the BRAND dashboard leaked another
 * brand's data — a creator who belongs to Brand A AND Brand B would expose Brand
 * B's campaign names / posts / views / earnings on Brand A's dashboard.
 *
 * The fix threads an optional `scopeBrandId` into every lane:
 *  - COMMUNITY callers pass nothing → the where-clause is UNCHANGED (all the
 *    member's campaigns/accounts/posts).
 *  - BRAND callers pass the brand id → every campaign/post/account query is
 *    ADDITIONALLY filtered to `Campaign.brandId === scopeBrandId` (directly for
 *    Campaign/ScheduledPost queries, transitively via
 *    `connectedAccount.campaign.brandId` for PlatformPost queries).
 *
 * These tests assert the exact WHERE-CLAUSE shape each lane emits in both modes,
 * so a future edit that drops the brand filter (re-opening the leak) fails here.
 * `prisma` (and the shared view-stats/thumbnail helpers) are mocked; the real
 * lane logic builds the queries we inspect.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  postTarget: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import {
  aggregateMembers,
  aggregateMemberEarnings,
  aggregateTimeSeries,
} from "@/app/api/community/dashboard/aggregate";
import { aggregateCampaigns } from "@/lib/community/dashboard/campaigns";
import { aggregateContent } from "@/lib/community/dashboard/content";
import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";
import { aggregateTrends, aggregateHeroKpis } from "@/lib/community/dashboard/trends";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

const BRAND = "brand-a";
const MEMBERS = ["creator-1", "creator-2"];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
});

/** Every `where` arg passed to a given prisma mock across all its calls. */
function wheres(mock: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return mock.mock.calls.map((c) => (c[0] as { where: Record<string, unknown> }).where);
}

// ─────────────────────────── aggregateMemberViewStats ──────────────────────

describe("aggregateMemberViewStats · brand scope", () => {
  it("BRAND: filters PlatformPost by connectedAccount.campaign.brandId", async () => {
    await aggregateMemberViewStats(MEMBERS, undefined, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.connectedAccount).toMatchObject({
      userId: { in: MEMBERS },
      disconnectedAt: null,
      campaign: { brandId: BRAND },
    });
  });

  it("COMMUNITY: omits the campaign filter (unchanged — all the member's posts)", async () => {
    await aggregateMemberViewStats(MEMBERS);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.connectedAccount).toMatchObject({
      userId: { in: MEMBERS },
      disconnectedAt: null,
    });
    expect((where.connectedAccount as Record<string, unknown>).campaign).toBeUndefined();
  });
});

// ───────────────────────────── aggregateMembers ────────────────────────────

describe("aggregateMembers · brand scope", () => {
  it("BRAND: filters the member's Campaign rows to this brand", async () => {
    await aggregateMembers(MEMBERS, "all", BRAND, BRAND);
    const campaignWhere = wheres(mockPrisma.campaign.findMany)[0];
    expect(campaignWhere).toMatchObject({
      userId: { in: MEMBERS },
      brandId: BRAND,
    });
    // …and the view-stats PlatformPost read is brand-scoped transitively.
    const ppWhere = wheres(mockPrisma.platformPost.findMany)[0];
    expect((ppWhere.connectedAccount as Record<string, unknown>).campaign).toEqual({
      brandId: BRAND,
    });
  });

  it("COMMUNITY: no brandId on the Campaign query (all the member's campaigns)", async () => {
    await aggregateMembers(MEMBERS, "all", "community-x");
    const campaignWhere = wheres(mockPrisma.campaign.findMany)[0];
    expect(campaignWhere.brandId).toBeUndefined();
    const ppWhere = wheres(mockPrisma.platformPost.findMany)[0];
    expect((ppWhere.connectedAccount as Record<string, unknown>).campaign).toBeUndefined();
  });

  it("BRAND: the brand-set loop does NOT drop the scoped brand (no bugged brandCount: 0)", async () => {
    // Regression for the Bugbot finding: buildOrgDashboard calls
    // aggregateMembers(communityId = orgId, scopeBrandId = orgId) for the brand
    // path, and the campaign query is pinned to `brandId === orgId`. The old
    // `brandId === communityId` skip therefore dropped EVERY scoped row, leaving
    // every creator at brandCount: 0 / brands: []. The scope must suppress that
    // skip so the brand's own campaigns surface as the (single) relevant brand.
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-1", name: "Cara", image: null },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-1",
        name: "Launch",
        brandId: BRAND,
        brand: { brandName: "Brand A", name: null },
      },
    ]);
    const out = await aggregateMembers(["creator-1"], "all", BRAND, BRAND);
    const row = out.find((m) => m.creatorId === "creator-1")!;
    expect(row.brands).toEqual(["Brand A"]);
    expect(row.brandCount).toBe(1);
  });

  it("COMMUNITY: the org's OWN campaign is still excluded from the brand set (skip preserved)", async () => {
    // The community rule is untouched: a campaign whose brand IS the community
    // org must NOT count as one of the member's external partner brands.
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-1", name: "Cara", image: null },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-1",
        name: "Partner Drop",
        brandId: "brand-real",
        brand: { brandName: "Real Brand", name: null },
      },
      {
        userId: "creator-1",
        name: "Own Program",
        brandId: "community-x",
        brand: { brandName: "Community X", name: null },
      },
    ]);
    const out = await aggregateMembers(["creator-1"], "all", "community-x");
    const row = out.find((m) => m.creatorId === "creator-1")!;
    expect(row.brands).toEqual(["Real Brand"]);
    expect(row.brandCount).toBe(1);
  });
});

// ───────────────────────── aggregateMemberEarnings ─────────────────────────

describe("aggregateMemberEarnings · brand scope", () => {
  it("BRAND: this brand's campaigns drive accrued spend (still pinned to brandId, no current-pay filter)", async () => {
    await aggregateMemberEarnings(MEMBERS, BRAND);
    const where = wheres(mockPrisma.campaign.findMany)[0];
    expect(where).toMatchObject({
      userId: { in: MEMBERS },
      brandId: BRAND,
    });
    // No paying-campaign `OR` filter — a cleared-pay campaign's snapshot rows
    // must still pay (matches the creator dashboard; the Phrasly undercount fix).
    expect(where.OR).toBeUndefined();
  });

  it("COMMUNITY: earnings span ALL the member's campaigns (no brandId, no current-pay filter)", async () => {
    await aggregateMemberEarnings(MEMBERS);
    const where = wheres(mockPrisma.campaign.findMany)[0];
    expect(where.brandId).toBeUndefined();
    expect(where.OR).toBeUndefined();
    expect(where).toMatchObject({ userId: { in: MEMBERS } });
  });
});

// ───────────────────────────── aggregateCampaigns ──────────────────────────

describe("aggregateCampaigns · brand scope", () => {
  it("BRAND: attribution pins ScheduledPost.campaign.brandId", async () => {
    await aggregateCampaigns(MEMBERS, BRAND);
    const where = wheres(mockPrisma.scheduledPost.findMany)[0];
    expect(where).toMatchObject({
      userId: { in: MEMBERS },
      status: "PUBLISHED",
      campaignId: { not: null },
      campaign: { brandId: BRAND },
    });
  });

  it("COMMUNITY: groups across ALL campaigns (no campaign.brandId filter)", async () => {
    await aggregateCampaigns(MEMBERS);
    const where = wheres(mockPrisma.scheduledPost.findMany)[0];
    expect(where.campaign).toBeUndefined();
    // BUG A guard preserved: never a concrete string campaignId.
    expect(typeof (where.campaignId as { not?: unknown })).toBe("object");
  });
});

// ───────────────────────────── aggregateContent ────────────────────────────

describe("aggregateContent · brand scope", () => {
  const identities = MEMBERS.map((id) => ({ creatorId: id, name: id }));

  it("BRAND: content is sourced only from this brand's campaign accounts", async () => {
    await aggregateContent(MEMBERS, identities, 12, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect((where.connectedAccount as Record<string, unknown>).campaign).toEqual({
      brandId: BRAND,
    });
  });

  it("COMMUNITY: all the member's synced content (no campaign filter)", async () => {
    await aggregateContent(MEMBERS, identities);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect((where.connectedAccount as Record<string, unknown>).campaign).toBeUndefined();
  });
});

// ─────────────────────────── aggregateCreatorsHealth ───────────────────────

describe("aggregateCreatorsHealth · brand scope", () => {
  const identities = MEMBERS.map((id) => ({ creatorId: id, name: id, image: null }));

  it("BRAND: health PlatformPost scan + view-stats are brand-scoped", async () => {
    await aggregateCreatorsHealth(MEMBERS, identities, 30, BRAND);
    // First platformPost.findMany is the health scan; the view-stats helper runs
    // a second platformPost.findMany — both must carry the campaign filter.
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect((where.connectedAccount as Record<string, unknown>).campaign).toEqual({
        brandId: BRAND,
      });
    }
  });

  it("COMMUNITY: no campaign filter on either PlatformPost read", async () => {
    await aggregateCreatorsHealth(MEMBERS, identities);
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect((where.connectedAccount as Record<string, unknown>).campaign).toBeUndefined();
    }
  });
});

// ─────────────────────────────── aggregateTimeSeries ───────────────────────

describe("aggregateTimeSeries · brand scope", () => {
  it("BRAND: both the ScheduledPost + PostTarget series pin the brand", async () => {
    await aggregateTimeSeries(MEMBERS, 90, BRAND);
    const spWhere = wheres(mockPrisma.scheduledPost.findMany)[0];
    expect(spWhere.campaign).toEqual({ brandId: BRAND });
    const ptWhere = wheres(mockPrisma.postTarget.findMany)[0];
    expect((ptWhere.scheduledPost as Record<string, unknown>).campaign).toEqual({
      brandId: BRAND,
    });
  });

  it("COMMUNITY: no campaign filter on either series read", async () => {
    await aggregateTimeSeries(MEMBERS);
    const spWhere = wheres(mockPrisma.scheduledPost.findMany)[0];
    expect(spWhere.campaign).toBeUndefined();
    const ptWhere = wheres(mockPrisma.postTarget.findMany)[0];
    expect((ptWhere.scheduledPost as Record<string, unknown>).campaign).toBeUndefined();
  });
});

// ───────────────────────────────── aggregateTrends ─────────────────────────

describe("aggregateTrends · brand scope", () => {
  it("BRAND: windowed posts + the account→campaign map are brand-scoped; new-members stays THIS org", async () => {
    await aggregateTrends(MEMBERS, "30d", BRAND, BRAND);
    // PlatformPost (views/cadence/earnings) — campaign filter present.
    const ppWhere = wheres(mockPrisma.platformPost.findMany)[0];
    expect((ppWhere.connectedAccount as Record<string, unknown>).campaign).toEqual({
      brandId: BRAND,
    });
    // account→campaign map — only this brand's paying campaigns.
    const campWhere = wheres(mockPrisma.campaign.findMany)[0];
    expect(campWhere.brandId).toBe(BRAND);
    // New-members reads THIS org's membership (always brandId === orgId).
    const bmWhere = wheres(mockPrisma.brandMembership.findMany)[0];
    expect(bmWhere.brandId).toBe(BRAND);
  });

  it("COMMUNITY: no campaign filter on posts or the account→campaign map", async () => {
    await aggregateTrends(MEMBERS, "30d", "community-x");
    const ppWhere = wheres(mockPrisma.platformPost.findMany)[0];
    expect((ppWhere.connectedAccount as Record<string, unknown>).campaign).toBeUndefined();
    const campWhere = wheres(mockPrisma.campaign.findMany)[0];
    expect(campWhere.brandId).toBeUndefined();
  });
});

// ───────────────────────────────── aggregateHeroKpis ───────────────────────

describe("aggregateHeroKpis · brand scope", () => {
  it("BRAND: all-time + windowed PlatformPost reads + the rate map are brand-scoped", async () => {
    await aggregateHeroKpis(MEMBERS, BRAND, BRAND);
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect((where.connectedAccount as Record<string, unknown>).campaign).toEqual({
        brandId: BRAND,
      });
    }
    const campWhere = wheres(mockPrisma.campaign.findMany)[0];
    expect(campWhere.brandId).toBe(BRAND);
    // Members KPI: THIS org's membership, regardless of scope.
    const bmWhere = wheres(mockPrisma.brandMembership.findMany)[0];
    expect(bmWhere.brandId).toBe(BRAND);
  });

  it("COMMUNITY: no campaign filter on the PlatformPost reads or the rate map", async () => {
    await aggregateHeroKpis(MEMBERS, "community-x");
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect((where.connectedAccount as Record<string, unknown>).campaign).toBeUndefined();
    }
    const campWhere = wheres(mockPrisma.campaign.findMany)[0];
    expect(campWhere.brandId).toBeUndefined();
  });
});
