/**
 * deriveInspirationCampaignsForCreators — only the ConnectedAccount.campaignId
 * open master counts as fromOpenMembership; brand refresh links never do.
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

describe("deriveInspirationCampaignsForCreators — account attachment", () => {
  it("uses ConnectedAccount.campaignId's open master, not sibling-handle joins", async () => {
    h.publicCreatorFindMany.mockResolvedValue([
      {
        id: "pc-maria",
        platform: "TIKTOK",
        username: "maria",
        popularNicheId: null,
      },
    ]);
    // Account is attached to Nook — even if the same user also joined Composio
    // on another handle, we only look at campaignId.
    h.connectedAccountFindMany.mockResolvedValue([
      {
        platform: "TIKTOK",
        username: "maria",
        campaignId: "replica-nook",
      },
    ]);
    // First campaign.findMany: the account's campaign row; second: open masters.
    h.campaignFindMany
      .mockResolvedValueOnce([
        {
          id: "replica-nook",
          name: "Nook",
          isMaster: false,
          masterCampaignId: "master-nook",
          nicheId: null,
          isJoinable: false,
          brand: null,
        },
      ])
      .mockResolvedValueOnce([
        { id: "master-nook", name: "Nook", nicheId: "niche-ai" },
      ]);

    // Refresh link to Composio must NOT win over account attachment.
    h.campaignRefreshLinkFindMany.mockResolvedValue([
      {
        target: { publicCreatorId: "pc-maria" },
        campaign: {
          id: "composio",
          name: "Composio",
          masterCampaignId: null,
          isMaster: true,
          brand: null,
        },
      },
    ]);

    const result = await deriveInspirationCampaignsForCreators(["pc-maria"]);

    expect(result.get("pc-maria")).toEqual({
      campaignId: "master-nook",
      campaignName: "Nook",
      fromOpenMembership: true,
    });
    // Open attachment resolved — no need for refresh-link fallback.
    expect(h.campaignRefreshLinkFindMany).not.toHaveBeenCalled();
  });

  it("does NOT treat a brand CampaignRefreshLink as membership", async () => {
    h.publicCreatorFindMany.mockResolvedValue([
      {
        id: "pc-media",
        platform: "INSTAGRAM",
        username: "mediamaxxr",
        popularNicheId: null,
      },
    ]);
    h.connectedAccountFindMany.mockResolvedValue([]);
    h.campaignRefreshLinkFindMany.mockResolvedValue([
      {
        target: { publicCreatorId: "pc-media" },
        campaign: {
          id: "ripple",
          name: "Ripple",
          masterCampaignId: null,
          isMaster: true,
          brand: null,
        },
      },
    ]);

    const result = await deriveInspirationCampaignsForCreators(["pc-media"]);

    expect(result.has("pc-media")).toBe(false);
  });

  it("still surfaces COMMUNITY refresh links as display-only (fromOpenMembership false)", async () => {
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
          id: "ugm",
          name: "UGM Program",
          masterCampaignId: null,
          isMaster: true,
          brand: { orgType: "COMMUNITY" },
        },
      },
    ]);

    const result = await deriveInspirationCampaignsForCreators(["pc-2"]);

    expect(result.get("pc-2")).toEqual({
      campaignId: "ugm",
      campaignName: "UGM Program",
      fromOpenMembership: false,
    });
  });

  it("ignores account attachment when the master is not joinable / is community", async () => {
    h.publicCreatorFindMany.mockResolvedValue([
      {
        id: "pc-3",
        platform: "INSTAGRAM",
        username: "closed",
        popularNicheId: null,
      },
    ]);
    h.connectedAccountFindMany.mockResolvedValue([
      {
        platform: "INSTAGRAM",
        username: "closed",
        campaignId: "replica-closed",
      },
    ]);
    h.campaignFindMany
      .mockResolvedValueOnce([
        {
          id: "replica-closed",
          name: "Closed Brand",
          isMaster: false,
          masterCampaignId: "master-closed",
          nicheId: null,
          isJoinable: false,
          brand: null,
        },
      ])
      // Master query filters isJoinable:true — empty means not open.
      .mockResolvedValueOnce([]);

    const result = await deriveInspirationCampaignsForCreators(["pc-3"]);
    expect(result.has("pc-3")).toBe(false);
  });
});
