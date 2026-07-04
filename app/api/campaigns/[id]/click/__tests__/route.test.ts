import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: { findUnique: vi.fn() },
    sponsoredCampaignClick: { create: vi.fn(), count: vi.fn() },
  },
  resolveActingUserId: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: mocks.resolveActingUserId,
}));
vi.mock("@/lib/session", () => ({
  requireSession: mocks.requireSession,
}));

import { POST, GET } from "../route";

const USER = "user-1";
const CAMP = "camp-1";

function sponsoredCampaign() {
  return {
    id: CAMP,
    userId: USER,
    brandId: "brand-1",
    brand: { orgType: "BRAND" as const },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({ actingUserId: USER, error: null });
  mocks.requireSession.mockResolvedValue({ userId: USER, error: null });
  mocks.prisma.campaign.findUnique.mockResolvedValue(sponsoredCampaign());
  mocks.prisma.sponsoredCampaignClick.create.mockResolvedValue({});
  mocks.prisma.sponsoredCampaignClick.count
    .mockResolvedValueOnce(5)
    .mockResolvedValueOnce(2);
});

describe("POST /api/campaigns/[id]/click", () => {
  it("records a click for a sponsored campaign", async () => {
    const res = await POST(
      new NextRequest(`http://localhost/api/campaigns/${CAMP}/click`, { method: "POST" }),
      { params: Promise.resolve({ id: CAMP }) },
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.sponsoredCampaignClick.create).toHaveBeenCalledWith({
      data: { campaignId: CAMP, userId: USER },
    });
    const body = await res.json();
    expect(body).toEqual({ totalClicks: 5, yourClicks: 2 });
  });

  it("returns 400 for non-sponsored campaigns", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      ...sponsoredCampaign(),
      brandId: null,
      brand: null,
    });
    const res = await POST(
      new NextRequest(`http://localhost/api/campaigns/${CAMP}/click`, { method: "POST" }),
      { params: Promise.resolve({ id: CAMP }) },
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /api/campaigns/[id]/click", () => {
  it("returns click stats for sponsored campaigns", async () => {
    mocks.prisma.sponsoredCampaignClick.count
      .mockReset()
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(3);
    const res = await GET(
      new NextRequest(`http://localhost/api/campaigns/${CAMP}/click`),
      { params: Promise.resolve({ id: CAMP }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      eligible: true,
      totalClicks: 10,
      yourClicks: 3,
    });
  });
});
