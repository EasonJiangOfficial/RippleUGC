/**
 * deriveInspirationCampaignsForCreators — prefer open (joinable) memberships
 * on the ConnectedAccount owner over community CampaignRefreshLinks.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  publicCreatorFindMany: vi.fn(),
  connectedAccountFindMany: vi.fn(),
  campaignFindMany: vi.fn(),
  campaignRefreshLinkFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: { findMany: (...a: unknown[]) => h.publicCreatorFindMany(...a) },
    connectedAccount: {
      findMany: (...a: unknown[]) => h.connectedAccountFindMany(...a),
    },
    campaign: { findMany: (...a: unknown[]) => h.campaignFindMany(...a) },
    campaignRefreshLink: {
      findMany: (...a: unknown[]) => h.campaignRefreshLinkFindMany(...a),
    },
  },
}));

import { deriveInspirationCampaignsForCreators } from "@/lib/campaign/niche-stamp";

beforeEach(() => {
  vi.clearAllMocks();
  h.publicCreatorFindMany.mockResolvedValue([]);
  h.connectedAccountFindMany.mockResolvedValue([]);
  h.campaignFindMany.mockResolvedValue([]);
  h.campaignRefreshLinkFindMany.mockResolvedValue([]);
});

describe("deriveInspirationCampaignsForCreators — open membership preference", () => {
  it("prefers an open joinable master on the ConnectedAccount owner over a community refresh link", async () => {
    h.publicCreatorFindMany.mockResolvedValue([
      {
        id: "pc-1",
        platform: "INSTAGRAM",
        username: "aahir_hacks",
        popularNicheId: "niche-ai",
      },
    ]);
    h.connectedAccountFindMany.mockResolvedValue([
      {
        userId: "user-1",
        platform: "INSTAGRAM",
        username: "aahir_hacks",
      },
    ]);

    // First campaign.findMany: user replicas; second: open masters.
    h.campaignFindMany
      .mockResolvedValueOnce([
        {
          userId: "user-1",
          createdAt: new Date("2026-07-20T00:00:00Z"),
          isMaster: false,
          masterCampaignId: "master-lovable",
          id: "replica-lovable",
          name: "Lovable",
          nicheId: null,
          isJoinable: false,
          brand: null,
        },
        {
          userId: "user-1",
          createdAt: new Date("2026-07-01T00:00:00Z"),
          isMaster: false,
          masterCampaignId: null,
          id: "replica-ugm",
          name: "User Generated Motion UGC Program",
          nicheId: null,
          isJoinable: false,
          brand: { orgType: "COMMUNITY" },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "master-lovable",
          name: "Lovable",
          nicheId: "niche-ai",
        },
      ]);

    // Must NOT fall through to refresh links when open membership exists.
    h.campaignRefreshLinkFindMany.mockResolvedValue([
      {
        target: { publicCreatorId: "pc-1" },
        campaign: {
          id: "ugm-replica",
          name: "User Generated Motion UGC Program",
          masterCampaignId: null,
          isMaster: false,
        },
      },
    ]);

    const result = await deriveInspirationCampaignsForCreators(["pc-1"]);

    expect(result.get("pc-1")).toEqual({
      campaignId: "master-lovable",
      campaignName: "Lovable",
      fromOpenMembership: true,
    });
    expect(h.campaignRefreshLinkFindMany).not.toHaveBeenCalled();
  });

  it("falls back to the newest refresh link when the owner has no open membership", async () => {
    h.publicCreatorFindMany.mockResolvedValue([
      {
        id: "pc-2",
        platform: "INSTAGRAM",
        username: "solo",
        popularNicheId: null,
      },
    ]);
    h.connectedAccountFindMany.mockResolvedValue([]);
    h.campaignRefreshLinkFindMany.mockResolvedValue([
      {
        target: { publicCreatorId: "pc-2" },
        campaign: {
          id: "camp-a",
          name: "Phrasly",
          masterCampaignId: null,
          isMaster: true,
        },
      },
    ]);
    h.campaignFindMany.mockResolvedValue([]);

    const result = await deriveInspirationCampaignsForCreators(["pc-2"]);

    expect(result.get("pc-2")).toEqual({
      campaignId: "camp-a",
      campaignName: "Phrasly",
      fromOpenMembership: false,
    });
  });

  it("when multiple open masters exist, prefers the one matching popularNicheId", async () => {
    h.publicCreatorFindMany.mockResolvedValue([
      {
        id: "pc-3",
        platform: "INSTAGRAM",
        username: "multi",
        popularNicheId: "niche-ai",
      },
    ]);
    h.connectedAccountFindMany.mockResolvedValue([
      { userId: "user-3", platform: "INSTAGRAM", username: "multi" },
    ]);
    h.campaignFindMany
      .mockResolvedValueOnce([
        {
          userId: "user-3",
          createdAt: new Date("2026-07-25T00:00:00Z"),
          isMaster: false,
          masterCampaignId: "master-finance",
          id: "r-fin",
          name: "invo",
          nicheId: null,
          isJoinable: false,
          brand: null,
        },
        {
          userId: "user-3",
          createdAt: new Date("2026-07-10T00:00:00Z"),
          isMaster: false,
          masterCampaignId: "master-ai",
          id: "r-ai",
          name: "Lovable",
          nicheId: null,
          isJoinable: false,
          brand: null,
        },
      ])
      .mockResolvedValueOnce([
        { id: "master-finance", name: "invo", nicheId: "niche-finance" },
        { id: "master-ai", name: "Lovable", nicheId: "niche-ai" },
      ]);

    const result = await deriveInspirationCampaignsForCreators(["pc-3"]);

    expect(result.get("pc-3")).toEqual({
      campaignId: "master-ai",
      campaignName: "Lovable",
      fromOpenMembership: true,
    });
  });
});
