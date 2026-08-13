/**
 * GET /api/campaigns/[id] — budgetCap visibility.
 *
 * Owner bug report (#981): "Why do I see the budget cap on the creator
 * side?... It's the brand's budget cap. The creator shouldn't have access
 * or should not be able to view that." #981 shipped the fix scoped to
 * BRAND-sponsored campaigns only (a COMMUNITY-org replica and a creator's
 * own standalone campaign kept budgetCap visible, on the theory that it was
 * "their own" planning number).
 *
 * Owner 2026-07-23 widened the rule: "budget cap is a brand campaign type
 * thing it shouldn't appear on open campaigns or campaigns you create
 * yourself... budget cap is for brands." budgetCap must now be OMITTED from
 * every creator-owned row this ownership-scoped route (`where: { id, userId
 * }`) can return — self-serve, COMMUNITY-org replica, AND brand-sponsored
 * replica alike — not merely brand-sponsored ones. It stays present ONLY
 * when the row is the org's own MASTER campaign (`isMaster: true`, whose
 * userId === the org's own account — see app/api/admin/campaigns/route.ts),
 * proving org-side management is unaffected by the widening.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    // Whole-campaign "Scheduled" stat count (the tile no longer derives it
    // from the paginated scheduledPosts slice). Resolves 0 by default.
    // `findMany` (2026-08-02): the post LIST is no longer a relation include —
    // it is two capped legs (actionable rows first, finished rows with the
    // leftover budget) run after the tenant guard. See
    // lib/campaigns/scheduled-post-window.ts. Empty here; the window itself is
    // covered by scheduled-post-window.test.ts.
    scheduledPost: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mocks.resolveActingUserId(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const USER_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function baseCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    userId: USER_ID,
    logo: null,
    masterCampaignId: null,
    isMaster: false,
    brandId: null,
    brand: null,
    connectedAccounts: [],
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: 0 },
    paymentPerVideo: null,
    cpmRate: null,
    budgetCap: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({ actingUserId: USER_ID, error: null });
});

describe("GET /api/campaigns/[id] — budgetCap visibility", () => {
  it("BRAND-sponsored campaign (replica, not master): response OMITS the budgetCap key entirely, even when a value is set on the row", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        brandId: "brand-1",
        brand: { id: "brand-1", brandName: "Acme", orgType: "BRAND" },
        budgetCap: new Prisma.Decimal(10_500),
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
    // Sanity: this is a targeted omission, not a broken response — other
    // fields still serialize normally.
    expect(body.brandSponsored).toBe(true);
  });

  it("BRAND-sponsored campaign with NO cap set: still omits the key (not `null`)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        brandId: "brand-1",
        brand: { id: "brand-1", brandName: "Acme", orgType: "BRAND" },
        budgetCap: null,
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
  });

  it("FAIL CLOSED: brandId set but brand relation absent (load failure) — still omits budgetCap", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        brandId: "brand-1",
        brand: undefined,
        budgetCap: new Prisma.Decimal(1_000),
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
    expect(body.brandSponsored).toBe(true);
  });

  it("WIDENED RULE: COMMUNITY-org replica now OMITS budgetCap too — creator-owned, but budget cap is brand/org-only per the 2026-07-23 widening", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        brandId: "brand-1",
        brand: { id: "brand-1", brandName: "Neighborhood Creators", orgType: "COMMUNITY" },
        budgetCap: new Prisma.Decimal(500),
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
    expect(body.brandSponsored).toBe(false);
  });

  it("WIDENED RULE: creator's own standalone (self-serve, no brandId) campaign now OMITS budgetCap — 'budget cap is for brands', not campaigns you create yourself", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({ budgetCap: new Prisma.Decimal(250) }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
  });

  it("WIDENED RULE: creator's own standalone campaign with no cap set — still omits the key (not merely null)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign({ budgetCap: null }));

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
  });

  it("ORG-SIDE UNAFFECTED: the org's OWN MASTER campaign (isMaster: true) keeps budgetCap present — this IS org-side management, not a creator view", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        userId: "brand-1",
        brandId: "brand-1",
        brand: { id: "brand-1", brandName: "Acme", orgType: "BRAND" },
        isMaster: true,
        budgetCap: new Prisma.Decimal(50_000),
      }),
    );
    mocks.resolveActingUserId.mockResolvedValue({ actingUserId: "brand-1", error: null });

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).toHaveProperty("budgetCap");
    expect(body.budgetCap).toBe(50_000);
  });

  it("ORG-SIDE UNAFFECTED: the org's OWN MASTER campaign with no cap set is present as null (not omitted)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        userId: "brand-1",
        brandId: "brand-1",
        brand: { id: "brand-1", brandName: "Acme", orgType: "BRAND" },
        isMaster: true,
        budgetCap: null,
      }),
    );
    mocks.resolveActingUserId.mockResolvedValue({ actingUserId: "brand-1", error: null });

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).toHaveProperty("budgetCap");
    expect(body.budgetCap).toBeNull();
  });
});
