/**
 * Tests for lib/campaign-delete.ts — graceful campaign dissolution
 * (audit cross P1-6).
 *
 * Verifies that deleting a campaign:
 *   - deletes the campaign's synced PlatformPosts (which strips their
 *     earnings + UnifiedVideoLinks via cascade),
 *   - DETACHES the campaign's ConnectedAccounts (campaignId → null) without
 *     deleting them — they must survive and stay reattachable,
 *   - dissolves UnifiedVideo groups left with fewer than 2 links while
 *     leaving still-valid (≥2 link) groups intact,
 *   - deletes the campaign row,
 *   - runs the whole thing inside one transaction.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma transaction client ──────────────────────────────────────────
const tx = vi.hoisted(() => ({
  connectedAccount: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  platformPost: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  unifiedVideoLink: {
    groupBy: vi.fn(),
  },
  unifiedVideo: {
    deleteMany: vi.fn(),
  },
  postTarget: {
    count: vi.fn(),
  },
  // Escrow epic (U3 round 2, M13/M20/L3).
  escrowReservation: {
    count: vi.fn(),
  },
  campaign: {
    delete: vi.fn(),
  },
}));

const mockPrisma = vi.hoisted(() => ({
  // $transaction(fn) just runs the callback with the tx client.
  $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { dissolveCampaign, CampaignDeleteBlockedError } from "@/lib/campaign-delete";

const CAMPAIGN_ID = "camp-1";

beforeEach(() => {
  vi.clearAllMocks();
  // Sensible defaults — individual tests override what they need.
  tx.connectedAccount.findMany.mockResolvedValue([]);
  tx.connectedAccount.updateMany.mockResolvedValue({ count: 0 });
  tx.platformPost.findMany.mockResolvedValue([]);
  tx.platformPost.deleteMany.mockResolvedValue({ count: 0 });
  tx.unifiedVideoLink.groupBy.mockResolvedValue([]);
  tx.unifiedVideo.deleteMany.mockResolvedValue({ count: 0 });
  // No in-flight publishing target by default.
  tx.postTarget.count.mockResolvedValue(0);
  // Escrow epic (U3 round 2): no OPEN reservation on any of this campaign's
  // pay cycles by default.
  tx.escrowReservation.count.mockResolvedValue(0);
  tx.campaign.delete.mockResolvedValue({ id: CAMPAIGN_ID });
});

describe("dissolveCampaign", () => {
  it("runs the whole dissolution inside one transaction", async () => {
    await dissolveCampaign(CAMPAIGN_ID);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("deletes the campaign row last", async () => {
    await dissolveCampaign(CAMPAIGN_ID);
    expect(tx.campaign.delete).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
    });
  });

  it("detaches connected accounts — sets campaignId null, never deletes them", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([
      { id: "acct-1" },
      { id: "acct-2" },
    ]);
    tx.connectedAccount.updateMany.mockResolvedValue({ count: 2 });

    const result = await dissolveCampaign(CAMPAIGN_ID);

    // Accounts are UPDATEd (detached), not deleted.
    expect(tx.connectedAccount.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["acct-1", "acct-2"] } },
      data: { campaignId: null },
    });
    expect(result.accountsDetached).toBe(2);
    // There is no connectedAccount.deleteMany — accounts must survive.
    expect(tx.connectedAccount).not.toHaveProperty("deleteMany");
  });

  it("deletes the campaign's PlatformPosts (strips earnings + links)", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.platformPost.findMany.mockResolvedValue([
      { id: "pp-1", unifiedVideoLink: null },
      { id: "pp-2", unifiedVideoLink: null },
    ]);
    tx.platformPost.deleteMany.mockResolvedValue({ count: 2 });

    const result = await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.platformPost.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1", "pp-2"] } },
    });
    expect(result.platformPostsDeleted).toBe(2);
  });

  it("dissolves a UnifiedVideo group left with fewer than 2 links", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    // One deleted post belonged to group uv-1.
    tx.platformPost.findMany.mockResolvedValue([
      { id: "pp-1", unifiedVideoLink: { unifiedVideoId: "uv-1" } },
    ]);
    tx.platformPost.deleteMany.mockResolvedValue({ count: 1 });
    // After deletion uv-1 has only 1 surviving link → must be dissolved.
    tx.unifiedVideoLink.groupBy.mockResolvedValue([
      { unifiedVideoId: "uv-1", _count: { _all: 1 } },
    ]);
    tx.unifiedVideo.deleteMany.mockResolvedValue({ count: 1 });

    const result = await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.unifiedVideo.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["uv-1"] } },
    });
    expect(result.unifiedVideosDissolved).toBe(1);
  });

  it("keeps a UnifiedVideo group that still has 2+ links intact", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.platformPost.findMany.mockResolvedValue([
      { id: "pp-1", unifiedVideoLink: { unifiedVideoId: "uv-1" } },
    ]);
    tx.platformPost.deleteMany.mockResolvedValue({ count: 1 });
    // uv-1 still has 2 surviving links (it was a 3-platform group) → keep.
    tx.unifiedVideoLink.groupBy.mockResolvedValue([
      { unifiedVideoId: "uv-1", _count: { _all: 2 } },
    ]);

    const result = await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.unifiedVideo.deleteMany).not.toHaveBeenCalled();
    expect(result.unifiedVideosDissolved).toBe(0);
  });

  it("dissolves a group whose links ALL disappeared (groupBy returns nothing)", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.platformPost.findMany.mockResolvedValue([
      { id: "pp-1", unifiedVideoLink: { unifiedVideoId: "uv-gone" } },
    ]);
    tx.platformPost.deleteMany.mockResolvedValue({ count: 1 });
    // No surviving links at all — groupBy yields no row for uv-gone.
    tx.unifiedVideoLink.groupBy.mockResolvedValue([]);
    tx.unifiedVideo.deleteMany.mockResolvedValue({ count: 1 });

    const result = await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.unifiedVideo.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["uv-gone"] } },
    });
    expect(result.unifiedVideosDissolved).toBe(1);
  });

  it("de-duplicates the touched-group set (multiple posts, same group)", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    // Two deleted posts in the SAME group uv-1.
    tx.platformPost.findMany.mockResolvedValue([
      { id: "pp-1", unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      { id: "pp-2", unifiedVideoLink: { unifiedVideoId: "uv-1" } },
    ]);
    tx.platformPost.deleteMany.mockResolvedValue({ count: 2 });
    tx.unifiedVideoLink.groupBy.mockResolvedValue([]);
    tx.unifiedVideo.deleteMany.mockResolvedValue({ count: 1 });

    await dissolveCampaign(CAMPAIGN_ID);

    // groupBy is queried with the distinct id list — uv-1 once, not twice.
    expect(tx.unifiedVideoLink.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { unifiedVideoId: { in: ["uv-1"] } },
      }),
    );
  });

  it("no-ops cleanly when the campaign has no accounts or posts", async () => {
    const result = await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.platformPost.deleteMany).not.toHaveBeenCalled();
    expect(tx.connectedAccount.updateMany).not.toHaveBeenCalled();
    expect(tx.unifiedVideoLink.groupBy).not.toHaveBeenCalled();
    expect(tx.campaign.delete).toHaveBeenCalledOnce();
    expect(result).toEqual({
      platformPostsDeleted: 0,
      accountsDetached: 0,
      unifiedVideosDissolved: 0,
    });
  });

  it("aborts (CampaignDeleteBlockedError) when a target is PUBLISHING in-flight", async () => {
    // The campaign-delete TOCTOU defence: a worker/retry publish claimed a
    // target after the route pre-flight passed. dissolveCampaign re-checks
    // inside the transaction (after the lock-acquiring updateMany) and must
    // abort rather than dissolve a campaign mid-publish.
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.postTarget.count.mockResolvedValue(1);

    await expect(dissolveCampaign(CAMPAIGN_ID)).rejects.toBeInstanceOf(
      CampaignDeleteBlockedError,
    );
    // The campaign row must NOT be deleted when the dissolution is blocked.
    expect(tx.campaign.delete).not.toHaveBeenCalled();
  });

  it("proceeds to delete the campaign when no target is in-flight", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.postTarget.count.mockResolvedValue(0);

    await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.postTarget.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "PUBLISHING" }),
      }),
    );
    expect(tx.campaign.delete).toHaveBeenCalledOnce();
  });

  it("aborts (CampaignDeleteBlockedError) when a pay cycle has an OPEN escrow reservation", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.escrowReservation.count.mockResolvedValue(1);

    await expect(dissolveCampaign(CAMPAIGN_ID)).rejects.toBeInstanceOf(
      CampaignDeleteBlockedError,
    );
    expect(tx.escrowReservation.count).toHaveBeenCalledWith({
      where: { status: "OPEN", payCycle: { campaignId: CAMPAIGN_ID } },
    });
    expect(tx.campaign.delete).not.toHaveBeenCalled();
  });

  it("proceeds when the campaign's pay cycles have no OPEN reservation", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.escrowReservation.count.mockResolvedValue(0);

    await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.campaign.delete).toHaveBeenCalledOnce();
  });

  it("detaches accounts even when they have no synced posts", async () => {
    tx.connectedAccount.findMany.mockResolvedValue([{ id: "acct-1" }]);
    tx.platformPost.findMany.mockResolvedValue([]);
    tx.connectedAccount.updateMany.mockResolvedValue({ count: 1 });

    const result = await dissolveCampaign(CAMPAIGN_ID);

    expect(tx.connectedAccount.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["acct-1"] } },
      data: { campaignId: null },
    });
    expect(result.accountsDetached).toBe(1);
    expect(tx.platformPost.deleteMany).not.toHaveBeenCalled();
  });
});
