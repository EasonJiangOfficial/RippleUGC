/**
 * Tests for the legacy `autoAddBrandCreatorsAsInspirationSources` wrapper.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const linkPublicCreatorToCampaign = vi.hoisted(() => vi.fn());

const mockPrisma = vi.hoisted(() => ({
  campaign: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  brandMembership: {
    findMany: vi.fn(),
  },
  connectedAccount: {
    findMany: vi.fn(),
  },
  postTarget: {
    findMany: vi.fn(),
  },
  publicCreator: {
    upsert: vi.fn(),
  },
  campaignRefreshLink: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/refresh/targets", () => ({
  linkPublicCreatorToCampaign,
  deleteCampaignRefreshLinks: vi.fn(),
}));

vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampInspirationCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import { autoAddBrandCreatorsAsInspirationSources } from "@/lib/brand-inspiration";

describe("autoAddBrandCreatorsAsInspirationSources (legacy wrapper)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    linkPublicCreatorToCampaign.mockResolvedValue("link-1");
    mockPrisma.publicCreator.upsert.mockResolvedValue({
      id: "pc-1",
      platform: "INSTAGRAM",
      username: "someone",
    });
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    mockPrisma.campaign.findMany.mockResolvedValue([]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    mockPrisma.postTarget.findMany.mockResolvedValue([]);
    mockPrisma.campaignRefreshLink.findMany.mockResolvedValue([]);
    mockPrisma.campaignRefreshLink.deleteMany.mockResolvedValue({ count: 0 });
  });

  it("does not throw on error (fire-and-forget)", async () => {
    mockPrisma.campaign.findUnique.mockRejectedValue(new Error("DB down"));

    await expect(
      autoAddBrandCreatorsAsInspirationSources("camp-1", "creator-1"),
    ).resolves.toBeUndefined();
  });

  it("returns early when campaign has no brandId", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({ brandId: null });

    await autoAddBrandCreatorsAsInspirationSources("camp-1", "creator-1");

    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("returns early when campaign is not found", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue(null);

    await autoAddBrandCreatorsAsInspirationSources("camp-1", "creator-1");

    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("does nothing when brand has no other members", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({ brandId: "brand-1" });
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-1" },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "camp-1", userId: "creator-1" },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    await autoAddBrandCreatorsAsInspirationSources("camp-1", "creator-1");

    expect(linkPublicCreatorToCampaign).not.toHaveBeenCalled();
  });
});
