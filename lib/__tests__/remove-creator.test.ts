/**
 * Unit tests for the shared `removeCreatorFromOrg` logic (lib/remove-creator.ts)
 * used by BOTH the brand and the community remove-creator routes.
 *
 * Verifies the full REMOVE contract:
 *   - deletes the BrandMembership row keyed on (orgId, creatorId) via deleteMany
 *     (concurrent-double-remove safe — count===0 → removed:false, no 500),
 *   - detaches the creator's ConnectedAccounts on THIS org's campaign
 *     (disconnectedAt set + campaignId nulled), scoped to campaign.brandId,
 *   - unlinks the creator's brand campaigns for THIS org (clears brandId),
 *   - removes the creator's CreatorPayoutInfo for THIS org,
 *   - cleans the bidirectional inspiration links (none orphaned),
 *   - NEVER deletes the User / Video / PlatformPost (no destructive tx calls),
 *   - IDOR-safe + idempotent: a non-member / already-removed creator is a no-op,
 *   - every write runs inside ONE transaction (atomic).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma. `$transaction(cb)` invokes cb with the same prisma-shaped
//    object so the inner removal logic runs against these mocks. ──
const mockPrisma = vi.hoisted(() => {
  const prismaObj = {
    brandMembership: {
      deleteMany: vi.fn(),
    },
    campaign: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    connectedAccount: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    creatorPayoutInfo: {
      deleteMany: vi.fn(),
    },
    publicCreator: {
      findMany: vi.fn(),
    },
    campaignRefreshLink: {
      deleteMany: vi.fn(),
    },
    // Present so a test can assert they are NEVER called (data preserved).
    user: { delete: vi.fn() },
    video: { deleteMany: vi.fn() },
    platformPost: { deleteMany: vi.fn() },
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(prismaObj)),
  };
  return prismaObj;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { removeCreatorFromOrg } from "@/lib/remove-creator";

const ORG = "org-1";
const CREATOR = "creator-1";

describe("removeCreatorFromOrg", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Member of this org by default.
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 1 });
    // This creator owns one brand campaign in this org; one OTHER creator's too.
    mockPrisma.campaign.findMany.mockImplementation(
      async ({ where }: { where: { userId?: string | { not: string } } }) => {
        // (1) this creator's campaigns: { brandId, userId: creatorId } (string)
        if (typeof where.userId === "string") {
          return [{ id: "camp-this" }];
        }
        // (2) other creators' campaigns: { brandId, userId: { not: creatorId } }
        return [{ id: "camp-other", userId: "creator-2" }];
      },
    );
    mockPrisma.campaign.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.connectedAccount.updateMany.mockResolvedValue({ count: 2 });
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "creator" },
    ]);
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.publicCreator.findMany.mockResolvedValue([{ id: "pc-1" }]);
    mockPrisma.campaignRefreshLink.deleteMany.mockResolvedValue({ count: 3 });
  });

  it("deletes the membership row via deleteMany keyed on (orgId, creatorId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.removed).toBe(true);
    expect(mockPrisma.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { brandId: ORG, creatorId: CREATOR },
    });
  });

  it("detaches the creator's accounts on THIS org's campaign (disconnect + null campaignId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.detachedAccounts).toBe(2);
    const call = mockPrisma.connectedAccount.updateMany.mock.calls[0]![0];

    // Scoped: only the creator's still-connected accounts whose campaign
    // belongs to THIS org (campaign.brandId === orgId).
    expect(call.where).toEqual({
      userId: CREATOR,
      disconnectedAt: null,
      campaign: { brandId: ORG },
    });
    // Soft-detach: set disconnectedAt + null the campaignId.
    expect(call.data.campaignId).toBeNull();
    expect(call.data.disconnectedAt).toBeInstanceOf(Date);
  });

  it("unlinks the creator's brand campaigns for THIS org (clears brandId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.unlinkedCampaigns).toBe(1);
    expect(mockPrisma.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["camp-this"] } },
      data: { brandId: null },
    });
  });

  it("removes the creator's CreatorPayoutInfo for THIS org only", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.removedPayoutInfo).toBe(1);
    expect(mockPrisma.creatorPayoutInfo.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: CREATOR, brandId: ORG },
    });
  });

  it("cleans the bidirectional inspiration links (none orphaned)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    // Two delete directions: this-creator-from-others + others-from-this-creator.
    expect(mockPrisma.campaignRefreshLink.deleteMany).toHaveBeenCalledTimes(2);
    expect(result.removedInspirationSources).toBe(6); // 3 + 3 from the mock

    // (a) this creator removed from OTHER brand creators' campaigns
    const calls = mockPrisma.campaignRefreshLink.deleteMany.mock.calls.map(
      (c) => c[0],
    );
    expect(calls).toContainEqual({
      where: {
        campaignId: { in: ["camp-other"] },
        target: { publicCreatorId: { in: ["pc-1"] } },
      },
    });
    // (b) other creators removed from THIS creator's brand campaigns
    expect(calls).toContainEqual({
      where: {
        campaignId: { in: ["camp-this"] },
        target: { publicCreatorId: { in: ["pc-1"] } },
      },
    });
  });

  it("resolves inspiration PublicCreators CASE-INSENSITIVELY (mixed-case account handles)", async () => {
    // The creator's ConnectedAccount carries a mixed-case handle; the backing
    // PublicCreator / sync links may be stored under different casing. An
    // exact-case lookup would miss them and leave stale links until the daily
    // reconcile — the cleanup lookup must be case-insensitive.
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "BeschyLifts" },
    ]);

    await removeCreatorFromOrg(ORG, CREATOR);

    // Every publicCreator.findMany OR clause resolves username with
    // { equals, mode: "insensitive" } — never a bare exact-case string.
    const pcCalls = mockPrisma.publicCreator.findMany.mock.calls.map((c) => c[0]);
    expect(pcCalls.length).toBeGreaterThan(0);
    for (const call of pcCalls) {
      for (const cond of call.where.OR) {
        expect(cond.username).toEqual({
          equals: "BeschyLifts",
          mode: "insensitive",
        });
      }
    }
  });

  it("NEVER deletes the creator User / Video / PlatformPost data", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);

    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
    expect(mockPrisma.video.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.deleteMany).not.toHaveBeenCalled();
  });

  it("runs the whole removal inside ONE transaction (atomic)", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("IDOR/idempotent: a non-member creator is a no-op (no further writes)", async () => {
    // Not a member of this org → deleteMany matched nothing.
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 0 });

    const result = await removeCreatorFromOrg(ORG, "someone-elses-creator");

    expect(result).toEqual({
      removed: false,
      detachedAccounts: 0,
      unlinkedCampaigns: 0,
      removedPayoutInfo: 0,
      removedInspirationSources: 0,
    });
    expect(mockPrisma.connectedAccount.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.creatorPayoutInfo.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaignRefreshLink.deleteMany).not.toHaveBeenCalled();
  });

  it("concurrent/double remove is safe: count===0 → removed:false, no throw (no 500)", async () => {
    // First call removes (count 1).
    mockPrisma.brandMembership.deleteMany.mockResolvedValueOnce({ count: 1 });
    const first = await removeCreatorFromOrg(ORG, CREATOR);
    expect(first.removed).toBe(true);

    // Second/concurrent call: the membership is already gone → deleteMany
    // matches nothing. The OLD findUnique-then-delete would have thrown a
    // Prisma "record not found" here (→ 500); deleteMany returns count 0.
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 0 });
    const second = await removeCreatorFromOrg(ORG, CREATOR);
    expect(second.removed).toBe(false);
    expect(second.detachedAccounts).toBe(0);
  });

  it("reports zeroed sub-counts when there is nothing to clean beyond membership", async () => {
    mockPrisma.connectedAccount.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.campaign.findMany.mockImplementation(
      async ({ where }: { where: { userId?: string | { not: string } } }) => {
        if (typeof where.userId === "string") return []; // no own campaigns
        return []; // no other campaigns
      },
    );
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 0 });

    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result).toEqual({
      removed: true,
      detachedAccounts: 0,
      unlinkedCampaigns: 0,
      removedPayoutInfo: 0,
      removedInspirationSources: 0,
    });
    // Membership is still deleted even with nothing else to clean.
    expect(mockPrisma.brandMembership.deleteMany).toHaveBeenCalledTimes(1);
    // No campaign ids → no unlink updateMany, no inspiration deletes.
    expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
  });
});
