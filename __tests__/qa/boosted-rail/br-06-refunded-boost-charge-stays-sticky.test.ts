/**
 * boosted-rail-06 — stickyPaidCampaignIds counts ANY CreditLedgerEntry at (BOOSTED_CAMPAIGN, campaignId),
 * including a REFUND, as evidence the campaign was paid. Black-box repro (lane DB, a10a11.mts): operator refunds
 * c2's 30-credit boost, user upgrades to MAX (3 included, 3 live) → the next-cycle sweep still charged c2 (and c3) 30.
 */
import { describe, it, expect } from "vitest";
import { stickyPaidCampaignIds } from "@/lib/plan/boosted-campaign-billing";

describe("boosted-rail-06: a fully refunded boost charge must not pin the campaign as paid", () => {
  it("ignores a campaign whose DEBIT was refunded in full", async () => {
    const boostedAt = new Date("2026-09-01T00:00:00Z");
    const tx = {
      creditLedgerEntry: {
        findMany: async () => [
          { createdAt: new Date("2026-09-01T10:00:00Z"), type: "DEBIT", amountCredits: -30 },
          { createdAt: new Date("2026-09-02T10:00:00Z"), type: "REFUND", amountCredits: 30 },
        ],
      },
    } as any;
    const sticky = await stickyPaidCampaignIds(tx, "u1", [
      { id: "c2", name: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt, archivedAt: null, masterCampaignId: null, partnerCallBookedAt: null } as any,
    ]);
    expect(sticky.has("c2")).toBe(false);
  });
});
