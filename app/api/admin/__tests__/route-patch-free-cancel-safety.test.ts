/**
 * ═══ PATCH /api/admin { plan: "FREE" } — THE MONEY SAFETY ═════════════════
 *
 * This branch is the only in-product way to cancel somebody (route.ts records
 * that on the 409 guard), and it had three ways to take a customer's money:
 *
 *  1. `cancelStripeSubscription` returns `Promise<void>` and swallows every
 *     error in a try/catch that only console.errors (lib/plan.ts:1046-1048).
 *     The route then nulled `stripeSubscriptionId` UNCONDITIONALLY — so on a
 *     Stripe failure, Stripe kept billing AND the id needed to cancel or
 *     refund was destroyed.
 *  2. With the `admin-override` SENTINEL stored, `isRealStripeSubscriptionId`
 *     is false and that helper falls through to LISTING AND CANCELLING EVERY
 *     ACTIVE SUBSCRIPTION ON THE CUSTOMER (up to 10), immediately,
 *     `prorate: false`.
 *  3. It never cleared the trial markers, so `effectivePlan` still resolved
 *     the row to MAX — the downgrade was a no-op on entitlement, and nulling
 *     the subscription id could even INCREASE access by making
 *     `isTrialActive` true.
 *
 * The capability is kept; each footgun gets a test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const persistLitePlanChangeMock = vi.hoisted(() => vi.fn(async (userId: string, data: unknown) => updateMock({ where: { id: userId }, data })));
vi.mock("@/lib/credits/lite-reset", () => ({ persistLitePlanChange: persistLitePlanChangeMock }));

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
// Tripwires: an operator-granted trial writes NO credit row (2026-10-23).
const creditWriteMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
    },
    creditAccount: { create: creditWriteMock, upsert: creditWriteMock },
    creditLedgerEntry: { create: creditWriteMock, upsert: creditWriteMock },
    $transaction: creditWriteMock,
  },
}));

const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  DUAL_ACCOUNT_SUBSCRIPTION_ID: "dual-account-max",
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
  // The REAL predicate's semantics: false for BOTH sentinels.
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

const retrieveMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe", () => ({
  stripe: { subscriptions: { retrieve: (...a: unknown[]) => retrieveMock(...a) } },
}));

const grantTrialCreditsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits", () => ({ grantTrialCredits: grantTrialCreditsMock }));

import { PATCH } from "../route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The row the handler reads before writing. */
function seedUser(over: Record<string, unknown> = {}) {
  findUniqueMock.mockResolvedValue({
    id: "u-1",
    plan: "MAX",
    stripeSubscriptionId: "sub_live123",
    stripeCustomerId: "cus_abc",
    creatorTrialAcceptedAt: null,
    creatorTrialCompletedAt: null,
    ...over,
  });
}

/** The `data` of the single user.update the handler performed. */
function writtenData(): Record<string, unknown> {
  return updateMock.mock.calls[0]?.[0]?.data ?? {};
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  updateMock.mockResolvedValue({});
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  retrieveMock.mockResolvedValue({ status: "canceled" });
});

describe("plan=FREE — the typed confirmation is a SERVER rule", () => {
  it("refuses without confirmCancellation, and writes nothing", async () => {
    seedUser();
    const res = await PATCH(patchReq({ userId: "u-1", plan: "FREE" }));
    expect(res.status).toBe(428);
    expect(updateMock).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    const body = await res.json();
    // The operator must be told what they are about to do, in the refusal.
    expect(body.error).toMatch(/IMMEDIATELY/);
    expect(body.error).toMatch(/WITHOUT PRORATION/i);
  });

  it("leaves every OTHER field unaffected by the new requirement", async () => {
    seedUser({ stripeSubscriptionId: null });
    const res = await PATCH(
      patchReq({ userId: "u-1", emailOnOpsAlerts: false }),
    );
    expect(res.status).toBe(200);
    expect(writtenData()).toEqual({ emailOnOpsAlerts: false });
  });
});

describe("plan=FREE — the DB clear is gated on a VERIFIED cancellation", () => {
  it("clears the billing record once Stripe confirms 'canceled'", async () => {
    seedUser();
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(200);
    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith("u-1");
    expect(retrieveMock).toHaveBeenCalledWith("sub_live123");
    const data = writtenData();
    expect(data.plan).toBe("FREE");
    expect(data.stripeSubscriptionId).toBeNull();
    expect(data.stripePriceId).toBeNull();
  });

  it("⛔ KEEPS THE SUBSCRIPTION ID when Stripe still reports the sub ACTIVE", async () => {
    // The core defect. `cancelStripeSubscription` resolves either way, so the
    // old code proceeded to destroy the only pointer back to a LIVE, BILLING
    // subscription.
    seedUser();
    retrieveMock.mockResolvedValue({ status: "active" });
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(502);
    expect(updateMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toContain("sub_live123");
    // Naming the customer is what lets the operator finish the job in Stripe.
    expect(body.error).toContain("cus_abc");
  });

  it("⛔ KEEPS THE SUBSCRIPTION ID when the verification call itself throws", async () => {
    seedUser();
    retrieveMock.mockRejectedValue(new Error("Stripe is down"));
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    // "could not ask" and "not cancelled" are the same answer: do not destroy
    // the billing record.
    expect(res.status).toBe(502);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("treats resource_missing as a confirmation — nothing is being billed", async () => {
    seedUser();
    retrieveMock.mockRejectedValue(
      Object.assign(new Error("No such subscription"), {
        code: "resource_missing",
      }),
    );
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(200);
    expect(writtenData().stripeSubscriptionId).toBeNull();
  });
});

describe("plan=FREE — the customer-wide sweep is refused outright", () => {
  it("⛔ NEVER calls the canceller on an `admin-override` sentinel", async () => {
    // Reaching lib/plan.ts with a non-real id lists up to 10 ACTIVE
    // subscriptions on the customer and cancels EVERY one, prorate:false.
    seedUser({ stripeSubscriptionId: "admin-override" });
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(409);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toContain("cus_abc");
    expect(body.error).toMatch(/EVERY active subscription/i);
  });

  it("⛔ NEVER calls the canceller on a `dual-account-max` sentinel either", async () => {
    seedUser({ stripeSubscriptionId: "dual-account-max" });
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(409);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
  });

  it("still works for a row with NO subscription id at all", async () => {
    // The routine case — resetting a trial account. Nothing to cancel, nothing
    // to sweep, and no Stripe call should be made.
    seedUser({ stripeSubscriptionId: null });
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(200);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(retrieveMock).not.toHaveBeenCalled();
    expect(writtenData().plan).toBe("FREE");
  });
});

describe("plan=FREE — the trial markers are cleared, so it is not a no-op", () => {
  it("clears trialEndsAt and records the decision", async () => {
    /**
     * Without this, `effectivePlan` (lib/plan-entitlement.ts:208-234) never
     * reaches `user.plan`: `needsTrialDecision` is false while the clock runs,
     * `isTrialActive` is then TRUE (trialEndsAt set, no decision, and the
     * route has just nulled the subscription id), and the function returns
     * "MAX". The sibling `trialDays === 0` branch clears `trialEndsAt` for
     * exactly this reason.
     */
    seedUser({ stripeSubscriptionId: null });
    await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    const data = writtenData();
    expect(data.trialEndsAt).toBeNull();
    expect(data.trialDecisionMade).toBe(true);
  });

  it("closes the 7-day MAX rollout trial, which has its OWN clock", async () => {
    // `effectivePlan` short-circuits to "MAX" while
    // `isCreatorRolloutTrialActive` holds, and only `creatorTrialCompletedAt`
    // stops it (lib/plan/creator-trial-rollout.ts:16-19).
    seedUser({
      stripeSubscriptionId: null,
      creatorTrialAcceptedAt: new Date("2026-09-08T00:00:00Z"),
      creatorTrialCompletedAt: null,
    });
    await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(writtenData().creatorTrialCompletedAt).toBeInstanceOf(Date);
  });

  it("does not re-stamp a rollout trial that already completed", async () => {
    const done = new Date("2026-09-01T00:00:00Z");
    seedUser({
      stripeSubscriptionId: null,
      creatorTrialAcceptedAt: new Date("2026-08-20T00:00:00Z"),
      creatorTrialCompletedAt: done,
    });
    await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(writtenData().creatorTrialCompletedAt).toBeUndefined();
  });
});

describe("the 409 on a real payer still stands for PAID tiers", () => {
  it("refuses LITE/PRO/MAX/ADMIN on a real sub_ holder", async () => {
    for (const plan of ["LITE", "PRO", "MAX", "ADMIN"]) {
      vi.clearAllMocks();
      requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
      updateMock.mockResolvedValue({});
      seedUser();
      const res = await PATCH(patchReq({ userId: "u-1", plan }));
      expect(res.status, plan).toBe(409);
      expect(updateMock).not.toHaveBeenCalled();
    }
  });

  it("accepts LITE on a row with no real subscription — the tier IS settable", async () => {
    // The panel could not reach LITE; the API always could. Pinned so the two
    // halves cannot drift apart again.
    seedUser({ stripeSubscriptionId: null });
    const res = await PATCH(patchReq({ userId: "u-1", plan: "LITE" }));
    expect(res.status).toBe(200);
    expect(writtenData().plan).toBe("LITE");
    expect(persistLitePlanChangeMock).toHaveBeenCalledWith("u-1", expect.objectContaining({ plan: "LITE" }));
    expect(writtenData().stripeSubscriptionId).toBe("admin-override");
  });
});

// SPEC CHANGED 2026-10-23 (owner: "Don't offer any credits."): `trialDays > 0`
// used to fund the trial through grantTrialCredits. It now writes 0 GRANT rows.
describe("trialDays — an operator-granted trial writes no credit GRANT", () => {
  it("stamps the trial and never calls the grant or a credit table", async () => {
    seedUser({ stripeSubscriptionId: null, plan: "FREE" });
    const res = await PATCH(patchReq({ userId: "u-1", trialDays: 7 }));
    expect(res.status).toBe(200);
    expect(writtenData().plan).toBe("MAX");
    expect(writtenData().trialEndsAt).toBeInstanceOf(Date);
    expect(grantTrialCreditsMock).not.toHaveBeenCalled();
    expect(creditWriteMock).not.toHaveBeenCalled();
  });
});
