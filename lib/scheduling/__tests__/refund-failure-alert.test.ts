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

const refundCreditsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits/refund", () => ({ refundCredits: refundCreditsMock }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      // publishHandoff: null ⇒ reached no rail ⇒ the ONE compensating case.
      findUnique: vi.fn(async () => ({ publishHandoff: null })),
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
  });
});
