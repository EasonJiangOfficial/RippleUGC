/**
 * `refundUnplaceableScheduledPost` — A FAILED REFUND MUST BE DURABLE, NOT
 * JUST `console.error`'d.
 *
 * ═══ THE DEFECT (Codex review finding) ═════════════════════════════════════
 * The compensating refund's own docblock says the swallow is deliberate ("a
 * refund failure must not replace the original scheduling error"), which is
 * correct — but until this fix, "swallowed" meant "printed to a log nobody
 * reads and never persisted anywhere". A creator can be charged for a post
 * that never published AND never get their credits back, with no operator
 * ever alerted — the exact failure mode `CREDIT_TOPUP_UNCREDITED` exists to
 * catch on the other side of the ledger (a paid top-up that didn't credit).
 *
 * This pins the fix: the catch block now ALSO calls `recordAlert`, filing a
 * durable, queryable `SystemAlert` row — the SAME pattern
 * `lib/stripe/credit-topup.ts` already uses for "the customer is owed and
 * nobody would otherwise know".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const recordAlertMock = vi.hoisted(() =>
  vi.fn<(input: import("@/lib/alerts/record").RecordAlertInput) => Promise<void>>(
    async () => {},
  ),
);
vi.mock("@/lib/alerts/record", () => ({ recordAlert: recordAlertMock }));
const notify = vi.hoisted(() => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notification-service", () => notify);

const refundCreditsMock = vi.hoisted(() => vi.fn());
/**
 * ⚠️ `refundableCredits` MUST BE MOCKED TOO, and `creditAccount.findUnique`
 * MUST BE STUBBED — see the prisma mock below.
 *
 * Not cosmetic. This file was written against a `refundUnplaceableScheduledPost`
 * that went straight to `refundCredits`; it now first calls
 * `premiumPostChargeState`, which reads the credit account and then the ledger
 * to answer "already paid?" NET (Σ DEBIT − Σ REFUND). Merging the two changes
 * together left this module mock covering only `refundCredits`, so
 * `premiumPostChargeState` threw a TypeError INSIDE the try — and the two tests
 * failed in opposite directions for the same reason: the happy path alerted
 * (correctly, it really had thrown), and the failure case PASSED FOR THE WRONG
 * REASON, filing its alert off the TypeError rather than off the rejected
 * refund it claims to pin.
 *
 * So: both tests must reach `refundCredits` for either to mean anything. Any
 * future read added to that path has to be stubbed here or this file starts
 * lying again in exactly the same way.
 */
const refundableCreditsMock = vi.hoisted(() =>
  vi.fn(async () => ({
    chargedCredits: 1.5,
    alreadyRefundedCredits: 0,
    refundableCredits: 1.5,
  })),
);
vi.mock("@/lib/credits/refund", () => ({
  refundCredits: refundCreditsMock,
  refundableCredits: refundableCreditsMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      // publishHandoff: null ⇒ reached no rail ⇒ the ONE compensating case.
      findUnique: vi.fn(async () => ({ publishHandoff: null })),
    },
    // Read by `premiumPostChargeState`. A missing account short-circuits to
    // "never charged", which would skip the ledger read this test needs.
    creditAccount: { findUnique: vi.fn(async () => ({ id: "acct_1" })) },
    // ⬅️ 2026-08-14, and it is the read the docblock above predicted.
    // `premiumPostChargeState` now asks "is this user credit-metered at all?"
    // FIRST, so that an unmetered creator is not judged from an empty ledger.
    // A PAYING PRO — genuinely metered — so the flow still falls through to the
    // ledger read both tests depend on.
    user: {
      findUnique: vi.fn(async () => ({
        plan: "PRO",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_live_pro",
        trialDecisionMade: true,
      })),
    },
  },
}));

import { refundUnplaceableScheduledPost } from "../hooks";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import type { ScheduleIntent } from "../types";

const intent: ScheduleIntent = {
  origin: "CREATOR_API",
  userId: "u1",
  campaignId: null,
  hasVideo: true,
  hasTargets: true,
  willPublish: true,
  plan: "PRO",
  premiumRail: true,
  campaignBoosted: true,
  targetCount: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("⛳ a refund that throws is recorded, not just printed", () => {
  it("files a CRITICAL SCHEDULING_REFUND_FAILED alert an operator can query", async () => {
    refundCreditsMock.mockRejectedValue(new Error("ledger write timed out"));

    // The function documents that it NEVER THROWS — the original scheduling
    // error must keep propagating from the caller, not this one.
    await expect(
      refundUnplaceableScheduledPost(intent, "post_1", "EXTERNAL_SHEET"),
    ).resolves.toBeUndefined();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const call = recordAlertMock.mock.calls[0]![0];
    expect(call.severity).toBe("CRITICAL");
    expect(call.source).toBe(ALERT_SOURCES.SCHEDULING_REFUND);
    expect(call.code).toBe(ALERT_CODES.SCHEDULING_REFUND_FAILED);
    // An operator needs to find the post from the alert alone.
    expect(call.entityId).toBe("post_1");
    expect(String(call.message)).toMatch(/post_1/);
    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        type: "CREDITS_REFUND_FAILED",
      }),
    );
  });

  it("never alerts on the happy path — a successful refund is not an incident", async () => {
    refundCreditsMock.mockResolvedValue({
      ok: true,
      duplicate: false,
      refundedCredits: 1.5,
      balanceCredits: 10,
      entryId: "e1",
    });

    await refundUnplaceableScheduledPost(intent, "post_1", "EXTERNAL_SHEET");
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "CREDITS_REFUNDED" }),
    );
  });
});
