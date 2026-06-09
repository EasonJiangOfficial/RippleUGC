/**
 * Unit tests for the shared `removeCreatorFromOrg` logic (lib/remove-creator.ts)
 * used by BOTH the brand and the community remove-creator routes.
 *
 * Verifies the core REMOVE contract:
 *   - deletes the BrandMembership row keyed on (orgId, creatorId),
 *   - detaches the creator's ConnectedAccounts on THIS org's campaign
 *     (disconnectedAt set + campaignId nulled), scoped to campaign.brandId,
 *   - NEVER deletes the User / Video / PlatformPost (no destructive tx calls),
 *   - IDOR-safe + idempotent: a non-member / already-removed creator is a no-op.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma. `$transaction(cb)` invokes cb with the same prisma-shaped
//    object so the inner membership/account logic runs against these mocks. ──
const mockPrisma = vi.hoisted(() => {
  const prismaObj = {
    brandMembership: {
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
    connectedAccount: {
      updateMany: vi.fn(),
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
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
    mockPrisma.brandMembership.delete.mockResolvedValue({ id: "mem-1" });
    mockPrisma.connectedAccount.updateMany.mockResolvedValue({ count: 2 });
  });

  it("deletes the membership row keyed on (orgId, creatorId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.removed).toBe(true);
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: ORG, creatorId: CREATOR } },
      select: { id: true },
    });
    expect(mockPrisma.brandMembership.delete).toHaveBeenCalledWith({
      where: { id: "mem-1" },
    });
  });

  it("detaches the creator's accounts on THIS org's campaign (disconnect + null campaignId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.detachedAccounts).toBe(2);
    expect(mockPrisma.connectedAccount.updateMany).toHaveBeenCalledTimes(1);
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

  it("NEVER deletes the creator User / Video / PlatformPost data", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);

    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
    expect(mockPrisma.video.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.deleteMany).not.toHaveBeenCalled();
  });

  it("runs the delete + detach inside ONE transaction (atomic)", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("IDOR/idempotent: a non-member creator is a no-op (no membership, no detach)", async () => {
    // Not a member of this org (another org's creator, or already removed).
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const result = await removeCreatorFromOrg(ORG, "someone-elses-creator");

    expect(result).toEqual({ removed: false, detachedAccounts: 0 });
    expect(mockPrisma.brandMembership.delete).not.toHaveBeenCalled();
    expect(mockPrisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("idempotent re-run after removal reports removed:false and touches nothing", async () => {
    // First call removes.
    mockPrisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "mem-1" });
    const first = await removeCreatorFromOrg(ORG, CREATOR);
    expect(first.removed).toBe(true);

    // Second call: membership already gone.
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const second = await removeCreatorFromOrg(ORG, CREATOR);
    expect(second).toEqual({ removed: false, detachedAccounts: 0 });
  });

  it("reports detachedAccounts:0 when the creator had no accounts on this org's campaign", async () => {
    mockPrisma.connectedAccount.updateMany.mockResolvedValue({ count: 0 });
    const result = await removeCreatorFromOrg(ORG, CREATOR);
    expect(result).toEqual({ removed: true, detachedAccounts: 0 });
    // Membership is still deleted even with no accounts to detach.
    expect(mockPrisma.brandMembership.delete).toHaveBeenCalledTimes(1);
  });
});
