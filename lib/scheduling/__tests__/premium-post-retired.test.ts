/**
 * THE PREMIUM_POST CHARGE IS RETIRED (owner, 2026-10-21, verbatim): "disable
 * the credits system except for editing, still allow it for that but for
 * posting boosted posting no longer exists".
 *
 * Every posting seam in lib/scheduling/hooks.ts used to debit or refund
 * PREMIUM_POST credits for a boosted-rail post. Each is now inert: given the
 * exact intent that USED to charge (a metered PRO creator, boosted deal, opted
 * in, video and targets, a transaction), not one credit function is reached.
 * Normal posting stays free, as it always was. EDIT is untouched (lib/credits).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const credits = vi.hoisted(() => ({
  debitCreditsInTx: vi.fn(),
  debitCredits: vi.fn(),
  refundCredits: vi.fn(),
  refundCreditsInTx: vi.fn(),
}));
vi.mock("@/lib/credits/debit", async (orig) => ({
  ...(await orig<typeof import("@/lib/credits/debit")>()),
  debitCreditsInTx: credits.debitCreditsInTx,
  debitCredits: credits.debitCredits,
}));
vi.mock("@/lib/credits/refund", async (orig) => ({
  ...(await orig<typeof import("@/lib/credits/refund")>()),
  refundCredits: credits.refundCredits,
  refundCreditsInTx: credits.refundCreditsInTx,
}));
const tx = vi.hoisted(() => ({
  creditAccount: { findUnique: vi.fn(async () => ({ id: "acct-1" })) },
  creditLedgerEntry: { findMany: vi.fn(async () => []), aggregate: vi.fn(async () => ({ _sum: {} })) },
  postTarget: { count: vi.fn(async () => 2) },
  scheduledPost: { findUnique: vi.fn(async () => ({ publishHandoff: null })) },
  $queryRaw: vi.fn(async () => []),
  $executeRaw: vi.fn(async () => 0),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { ...tx, $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } }));

import {
  reconcilePremiumPostCharge,
  recordScheduledPostPublishable,
  recordScheduledPostsCreated,
  refundUnplaceableScheduledPost,
} from "../hooks";
import type { ScheduleIntent } from "../types";

const chargedIntent: ScheduleIntent = {
  origin: "CREATOR_API",
  userId: "u1",
  campaignId: "c1",
  hasVideo: true,
  hasTargets: true,
  targetCount: 2,
  willPublish: true,
  premiumRail: true,
  campaignBoosted: true,
  plan: "PRO",
  tx: tx as never,
};

const noCreditCall = () => {
  for (const fn of Object.values(credits)) expect(fn).not.toHaveBeenCalled();
};

beforeEach(() => vi.clearAllMocks());

describe("no posting seam moves a credit", () => {
  it("recordScheduledPostsCreated posts no PREMIUM_POST debit at creation", async () => {
    await expect(recordScheduledPostsCreated(chargedIntent, ["p1"])).resolves.toBeUndefined();
    noCreditCall();
  });

  it.each(["EXTERNAL_SHEET", "PUBLISH_QUEUE"] as const)(
    "recordScheduledPostPublishable charges nothing for %s",
    async (destination) => {
      await expect(recordScheduledPostPublishable(chargedIntent, "p1", destination)).resolves.toEqual({ charged: false });
      noCreditCall();
    },
  );

  it("refundUnplaceableScheduledPost gives nothing back (nothing new was taken)", async () => {
    await expect(refundUnplaceableScheduledPost(chargedIntent, "p1", "EXTERNAL_SHEET")).resolves.toBeUndefined();
    noCreditCall();
  });

  it.each([true, false])("reconcilePremiumPostCharge (onPremiumRail %s) neither charges nor refunds", async (onPremiumRail) => {
    await expect(
      reconcilePremiumPostCharge({
        tx: tx as never,
        userId: "u1",
        plan: "PRO",
        postId: "p1",
        targetCount: 4,
        onPremiumRail,
        origin: "CREATOR_API",
      }),
    ).resolves.toEqual({ charged: 0, refunded: 0, netCredits: 0 });
    noCreditCall();
  });
});
