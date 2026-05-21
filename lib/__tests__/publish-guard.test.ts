/**
 * Tests for lib/publish-guard.ts — the campaign-delete TOCTOU guard.
 *
 * verifyTargetCampaignIntact() is the publish-time re-check that closes a race:
 * a publish job enqueued before a campaign is deleted still holds a stale,
 * in-memory snapshot of the connected account (with valid tokens). Without this
 * guard the worker (and the retry-target route) would publish to an account the
 * user just detached by deleting the campaign.
 *
 * Intact (safe to publish):
 *   - the post never had a campaign (originalCampaignId is null), or
 *   - the campaign still exists AND the account is still attached to it.
 *
 * Not intact (must NOT publish):
 *   - the campaign row is gone (deleted mid-flight), or
 *   - the connected account row is gone, or
 *   - the account's campaignId no longer matches (detached / reassigned).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  connectedAccount: { findUnique: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { verifyTargetCampaignIntact } from "@/lib/publish-guard";

const CAMPAIGN_ID = "camp-1";
const ACCOUNT_ID = "acct-1";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("verifyTargetCampaignIntact", () => {
  it("is intact when the post never had a campaign (no DB read needed)", async () => {
    const result = await verifyTargetCampaignIntact(null, ACCOUNT_ID);

    expect(result.intact).toBe(true);
    // A campaign delete cannot affect a post with no campaign — skip DB I/O.
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.connectedAccount.findUnique).not.toHaveBeenCalled();
  });

  it("is intact when the campaign exists and the account is still attached", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({ id: CAMPAIGN_ID });
    mockPrisma.connectedAccount.findUnique.mockResolvedValue({
      id: ACCOUNT_ID,
      campaignId: CAMPAIGN_ID,
    });

    const result = await verifyTargetCampaignIntact(CAMPAIGN_ID, ACCOUNT_ID);

    expect(result.intact).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it("is NOT intact when the campaign was deleted mid-flight", async () => {
    // The campaign row is gone — dissolveCampaign() deleted it.
    mockPrisma.campaign.findUnique.mockResolvedValue(null);
    mockPrisma.connectedAccount.findUnique.mockResolvedValue({
      id: ACCOUNT_ID,
      // onDelete: SetNull cleared the link too.
      campaignId: null,
    });

    const result = await verifyTargetCampaignIntact(CAMPAIGN_ID, ACCOUNT_ID);

    expect(result.intact).toBe(false);
    expect(result.reason).toContain("deleted");
  });

  it("is NOT intact when the connected account no longer exists", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({ id: CAMPAIGN_ID });
    mockPrisma.connectedAccount.findUnique.mockResolvedValue(null);

    const result = await verifyTargetCampaignIntact(CAMPAIGN_ID, ACCOUNT_ID);

    expect(result.intact).toBe(false);
    expect(result.reason).toContain("no longer exists");
  });

  it("is NOT intact when the account was detached (campaignId → null)", async () => {
    // The campaign still exists (a separate campaign was deleted, or the
    // account was simply moved off) but this account is no longer attached.
    mockPrisma.campaign.findUnique.mockResolvedValue({ id: CAMPAIGN_ID });
    mockPrisma.connectedAccount.findUnique.mockResolvedValue({
      id: ACCOUNT_ID,
      campaignId: null,
    });

    const result = await verifyTargetCampaignIntact(CAMPAIGN_ID, ACCOUNT_ID);

    expect(result.intact).toBe(false);
    expect(result.reason).toContain("no longer attached");
  });

  it("is NOT intact when the account was reassigned to a different campaign", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({ id: CAMPAIGN_ID });
    mockPrisma.connectedAccount.findUnique.mockResolvedValue({
      id: ACCOUNT_ID,
      campaignId: "some-other-campaign",
    });

    const result = await verifyTargetCampaignIntact(CAMPAIGN_ID, ACCOUNT_ID);

    expect(result.intact).toBe(false);
    expect(result.reason).toContain("no longer attached");
  });

  it("reads the campaign and the account by their exact ids", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({ id: CAMPAIGN_ID });
    mockPrisma.connectedAccount.findUnique.mockResolvedValue({
      id: ACCOUNT_ID,
      campaignId: CAMPAIGN_ID,
    });

    await verifyTargetCampaignIntact(CAMPAIGN_ID, ACCOUNT_ID);

    expect(mockPrisma.campaign.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: CAMPAIGN_ID } }),
    );
    expect(mockPrisma.connectedAccount.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ACCOUNT_ID } }),
    );
  });

  it("uses the supplied transaction client instead of the singleton", async () => {
    // The retry-target route passes its interactive-transaction client so the
    // integrity check serializes inside that transaction (race-proof against
    // dissolveCampaign). Verify the passed client — not the singleton — is hit.
    const tx = {
      campaign: { findUnique: vi.fn().mockResolvedValue({ id: CAMPAIGN_ID }) },
      connectedAccount: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: ACCOUNT_ID, campaignId: CAMPAIGN_ID }),
      },
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await verifyTargetCampaignIntact(
      CAMPAIGN_ID,
      ACCOUNT_ID,
      tx as any,
    );

    expect(result.intact).toBe(true);
    expect(tx.campaign.findUnique).toHaveBeenCalledOnce();
    expect(tx.connectedAccount.findUnique).toHaveBeenCalledOnce();
    // The singleton must NOT have been touched.
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.connectedAccount.findUnique).not.toHaveBeenCalled();
  });
});
