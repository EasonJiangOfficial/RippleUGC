/**
 * A REFUNDED CREDIT PACK IS NOT A REFUNDED PLAN.
 *
 * `STRIPE_TOPUP` appeared in exactly one place in the codebase — the grant. So
 * `charge.refunded` on a credit pack fell through the webhook's dispatch to
 * `alertPlatformChargeReversal`, which resolves the charge by the User's
 * `stripeCustomerId` and files "Plan charge refunded — review whether paid
 * access should be revoked".
 *
 * Two wrongs in one alert: the credits stay spendable with nobody told to look
 * at the ledger, AND an operator is pointed at a SUBSCRIPTION that was never
 * refunded, so acting on the alert revokes access the customer still paid for.
 *
 * These tests fix the CLASSIFICATION and the NUMBERS. They deliberately do not
 * assert a claw-back: whether (and how far) to reverse credits that may already
 * be spent is the owner's call, and the alert exists to put that decision in
 * front of a human with the shortfall already computed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const db = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { creditLedgerEntry: { findFirst: db.findFirst } },
}));

interface RecordedAlert {
  code: string;
  severity: string;
  entityType?: string;
  entityId?: string;
  message: string;
  context: Record<string, number | string>;
}
const alerts = vi.hoisted(() => ({
  recordAlert: vi.fn(async (_a: unknown) => undefined),
}));
/** The single alert this call filed. Fails loudly rather than returning undefined. */
function filedAlert(): RecordedAlert {
  const call = alerts.recordAlert.mock.calls.at(-1);
  if (!call) throw new Error("no alert was recorded");
  return call[0] as RecordedAlert;
}
vi.mock("@/lib/alerts/record", () => alerts);

import { handleCreditTopupChargeReversal } from "@/lib/stripe/credit-topup";

const CHARGE = { id: "ch_1" } as never;

function grant(granted: number, balance: number) {
  return {
    id: "cle_1",
    refId: "cs_topup_1",
    userId: "u_buyer",
    amountCredits: new Prisma.Decimal(granted),
    account: { balanceCredits: new Prisma.Decimal(balance) },
  };
}

describe("handleCreditTopupChargeReversal", () => {
  beforeEach(() => {
    db.findFirst.mockReset();
    alerts.recordAlert.mockClear();
  });

  it("classifies a top-up refund as a TOP-UP refund, not a plan refund", async () => {
    db.findFirst.mockResolvedValue(grant(100, 100));

    const result = await handleCreditTopupChargeReversal(CHARGE, "refunded", ["cs_topup_1"]);

    // `matched` is what stops the webhook falling through to the plan alert.
    expect(result).toEqual({ matched: true, grantedCredits: 100 });
    expect(alerts.recordAlert).toHaveBeenCalledTimes(1);

    const alert = filedAlert();
    expect(alert.code).toBe("CREDIT_TOPUP_CHARGE_REVERSED");
    expect(alert.code).not.toBe("STRIPE_PLAN_CHARGE_REVERSED");
    expect(alert.severity).toBe("CRITICAL");
    // Scoped to the BUYER, not to a Stripe customer id.
    expect(alert.entityType).toBe("user");
    expect(alert.entityId).toBe("u_buyer");
    // And it must say out loud that this is not the plan, so nobody revokes a
    // subscription that was never reversed.
    expect(alert.message).toMatch(/NOT a plan refund/);
    expect(alert.message).toMatch(/do not revoke paid access/i);
  });

  it("reports the shortfall when the credits are already spent", async () => {
    db.findFirst.mockResolvedValue(grant(100, 30));

    await handleCreditTopupChargeReversal(CHARGE, "refunded", ["cs_topup_1"]);

    const { context } = filedAlert();
    expect(context.grantedCredits).toBe(100);
    expect(context.balanceCredits).toBe(30);
    // The number that makes the claw-back a DECISION: only 30 of the 100 can be
    // reversed without driving the balance negative.
    expect(context.reclaimableCredits).toBe(30);
  });

  it("never proposes reclaiming more than was granted", async () => {
    db.findFirst.mockResolvedValue(grant(100, 4000));

    await handleCreditTopupChargeReversal(CHARGE, "refunded", ["cs_topup_1"]);

    expect(filedAlert().context.reclaimableCredits).toBe(100);
  });

  it("handles a chargeback the same way a refund is handled", async () => {
    db.findFirst.mockResolvedValue(grant(100, 100));

    const result = await handleCreditTopupChargeReversal(CHARGE, "disputed", ["cs_topup_1"]);

    expect(result.matched).toBe(true);
    expect(filedAlert().context.kind).toBe("disputed");
  });

  it("does NOT match a plan charge, so the plan alert still fires for one", async () => {
    db.findFirst.mockResolvedValue(null);

    const result = await handleCreditTopupChargeReversal(CHARGE, "refunded", ["cs_sub_1"]);

    expect(result).toEqual({ matched: false, grantedCredits: 0 });
    expect(alerts.recordAlert).not.toHaveBeenCalled();
  });

  it("does not query at all when the charge has no checkout session", async () => {
    const result = await handleCreditTopupChargeReversal(CHARGE, "refunded", []);

    expect(result.matched).toBe(false);
    expect(db.findFirst).not.toHaveBeenCalled();
  });

  it("looks the grant up by the LEDGER, not by the Stripe session alone", async () => {
    // A session that never credited (BAD_METADATA / CANNOT_HOLD_CREDITS) has no
    // ledger row, so there is nothing to claw back and nothing to confuse.
    db.findFirst.mockResolvedValue(grant(100, 100));

    await handleCreditTopupChargeReversal(CHARGE, "refunded", ["cs_a", "cs_b"]);

    const query = db.findFirst.mock.calls.at(-1)?.[0] as { where: unknown };
    expect(query.where).toMatchObject({
      type: "TOPUP",
      refType: "STRIPE_TOPUP",
      refId: { in: ["cs_a", "cs_b"] },
    });
  });
});
