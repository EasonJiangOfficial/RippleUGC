/**
 * GET /api/campaigns/[id] — budgetCap visibility.
 *
 * Owner bug report: "Why do I see the budget cap on the creator side?...
 * It's the brand's budget cap. The creator shouldn't have access or should
 * not be able to view that." budgetCap is the org's OWN financial-planning
 * number on a brand-sponsored campaign — the fix is not "read-only", it's
 * "absent entirely": a brand-sponsored campaign's GET response must OMIT
 * the `budgetCap` key outright (not merely serialize it as null), so a
 * creator inspecting the raw network response can never see it either.
 *
 * A COMMUNITY-org replica (brandId set, brand.orgType === "COMMUNITY") and
 * a creator's own standalone campaign are BOTH creator-owned — budgetCap is
 * their own planning number, not the org's — so it stays present there,
 * mirroring the PATCH strip's isBrandSponsoredReplica gate
 * (patch-brand-pay-rail.test.ts / budget-cap-validation.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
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
  it("BRAND-sponsored campaign: response OMITS the budgetCap key entirely, even when a value is set on the row", async () => {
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

  it("COMMUNITY-org replica: budgetCap stays PRESENT — creator-owned, not org data", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        brandId: "brand-1",
        brand: { id: "brand-1", brandName: "Neighborhood Creators", orgType: "COMMUNITY" },
        budgetCap: new Prisma.Decimal(500),
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).toHaveProperty("budgetCap");
    expect(body.budgetCap).toBe(500);
    expect(body.brandSponsored).toBe(false);
  });

  it("creator's own standalone campaign (no brandId): budgetCap stays present", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({ budgetCap: new Prisma.Decimal(250) }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).toHaveProperty("budgetCap");
    expect(body.budgetCap).toBe(250);
  });

  it("creator's own standalone campaign with no cap set: budgetCap present as null", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign({ budgetCap: null }));

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body).toHaveProperty("budgetCap");
    expect(body.budgetCap).toBeNull();
  });
});
