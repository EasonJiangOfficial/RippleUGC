/**
 * app/api/admin/__tests__/route-patch-comp-preserves-stripe.test.ts — D-7.
 *
 * ═══ COMPING A PAYING CUSTOMER DESTROYED THE ID NEEDED TO STOP BILLING ═════
 * `PATCH /api/admin` has always had a guard against clobbering a real Stripe
 * subscription — but it was scoped to ONE of the two branches that clobber it:
 *
 *     if (trialDays !== undefined && user.stripeSubscriptionId?.startsWith("sub_"))
 *         → 409 "cancel it on Stripe first"
 *
 * The PLAN branch, three lines further down, does the same damage with no guard
 * at all:
 *
 *     updateData.stripeSubscriptionId = ADMIN_OVERRIDE_SUBSCRIPTION_ID;
 *
 * So an admin comping a PAYING customer to PRO/MAX (the single most likely
 * launch-support action there is — "sorry about that, have a month on us")
 * overwrites `sub_live_…` with the string `"admin-override"`. Two things then
 * happen at once, and both are irreversible from inside the product:
 *   · Stripe KEEPS BILLING the customer — nothing was cancelled;
 *   · the id required to cancel or refund them is GONE from our database.
 *
 * `syncPlanFromStripe` deliberately skips the sentinel, so nothing ever
 * reconciles it back. Recovery means finding the customer by hand in the Stripe
 * dashboard.
 *
 * ═══ ONE NOTION OF "REAL", AND ONE GUARD FOR BOTH BRANCHES ═════════════════
 * The fix reuses `isRealStripeSubscriptionId` from `lib/plan.ts` — the helper
 * every other "real payer" gate in the repo already reads (checkout, billing,
 * reconcile, trial-fingerprint, recycle-taint) — instead of the hand-rolled
 * `.startsWith("sub_")` this route had inlined. A second notion of "real" is
 * how the two branches drifted apart in the first place.
 *
 * REFUSING is the right shape rather than silently cancelling on the admin's
 * behalf: cancelling a real subscription is not something to infer from a plan
 * dropdown. `plan: "FREE"` stays allowed because it ALREADY cancels on Stripe
 * first, deliberately and explicitly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
    },
    $transaction: (cb: (tx: unknown) => unknown) =>
      cb({
        user: { update: (...args: unknown[]) => updateMock(...args) },
        driveWatchFolder: { findMany: vi.fn(), update: vi.fn() },
      }),
  },
}));

// The route now VERIFIES the cancellation with Stripe before clearing the
// billing record; "canceled" is the confirmation this file's FREE case needs.
vi.mock("@/lib/stripe", () => ({
  stripe: {
    subscriptions: { retrieve: vi.fn().mockResolvedValue({ status: "canceled" }) },
  },
}));

vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  DUAL_ACCOUNT_SUBSCRIPTION_ID: "dual-account-max",
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
  // The REAL predicate, not a stub that always agrees with the test: this is
  // the one notion of "real" the fix is required to reuse.
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { PATCH } from "../route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A customer Stripe is actively billing right now. */
const PAYING = {
  id: "u-1",
  plan: "PRO",
  stripeSubscriptionId: "sub_live_1A2b3C",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue(PAYING);
  updateMock.mockResolvedValue({});
});

describe("D-7 — comping a PAYING customer is refused, not silently applied", () => {
  it.each(["LITE", "PRO", "MAX", "ADMIN"])(
    "409s on plan=%s and writes NOTHING",
    async (plan) => {
      const res = await PATCH(patchReq({ userId: "u-1", plan }));

      expect(res.status).toBe(409);
      // ⛔ The Stripe reference must still be in the database afterwards.
      expect(updateMock).not.toHaveBeenCalled();
      // ...and we must not have cancelled anything on their behalf either.
      expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    },
  );

  it("names the subscription id, so the admin can go and cancel it", async () => {
    const res = await PATCH(patchReq({ userId: "u-1", plan: "PRO" }));

    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("sub_live_1A2b3C");
    expect(body.error).toMatch(/cancel/i);
  });

  it("still refuses the trialDays branch — the original guard is not lost", async () => {
    const res = await PATCH(patchReq({ userId: "u-1", trialDays: 30 }));

    expect(res.status).toBe(409);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("refuses when BOTH branches are sent at once — at VALIDATION, before the guard", async () => {
    // Not a 409: `updateUserSchema` already `.refine`s plan+trialDays apart
    // (cross-feature P1-2 — both write `updateData.plan`, so sending both let
    // trialDays silently clobber an explicit plan). So this combination never
    // reaches the subscription guard at all. Asserted anyway, because the
    // property that matters to D-7 is "nothing is written", and it is worth
    // pinning that BOTH refusals deliver it.
    const res = await PATCH(patchReq({ userId: "u-1", plan: "MAX", trialDays: 7 }));

    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
  });
});

describe("D-7 — everything that was legitimate stays legitimate", () => {
  it("comps a user who has never paid (null subscription)", async () => {
    findUniqueMock.mockResolvedValue({
      id: "u-2",
      plan: "FREE",
      stripeSubscriptionId: null,
    });

    const res = await PATCH(patchReq({ userId: "u-2", plan: "PRO" }));

    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan: "PRO",
          stripeSubscriptionId: "admin-override",
        }),
      }),
    );
  });

  it("re-comps a user already on the admin-override sentinel", async () => {
    // The sentinel is NOT a real subscription — `isRealStripeSubscriptionId`
    // returns false for it — so overwriting it costs nothing.
    findUniqueMock.mockResolvedValue({
      id: "u-3",
      plan: "PRO",
      stripeSubscriptionId: "admin-override",
    });

    const res = await PATCH(patchReq({ userId: "u-3", plan: "MAX" }));

    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it("re-comps a dual-account MAX grant (also not a real Stripe id)", async () => {
    findUniqueMock.mockResolvedValue({
      id: "u-4",
      plan: "MAX",
      stripeSubscriptionId: "dual-account-max",
    });

    const res = await PATCH(patchReq({ userId: "u-4", plan: "PRO" }));

    expect(res.status).toBe(200);
  });

  it("⚠️ plan=FREE on a PAYING customer is STILL allowed — it cancels on Stripe first", async () => {
    /**
     * ⛳ MOVED TO THE NEW RULING (2026-09-10), NOT WEAKENED. This test's
     * SUBJECT is unchanged and is still the point: FREE must stay allowed on a
     * real payer, because it is the only in-product way to stop billing
     * somebody. What moved is the CONTRACT it exercises. `plan: "FREE"` now
     * requires `confirmCancellation: true` (428 without it) and clears the
     * billing record only once Stripe has CONFIRMED the cancellation, because
     * `cancelStripeSubscription` resolves `void` whether it worked or not
     * (lib/plan.ts:1046-1048) — so the old sequence destroyed the `sub_` id on
     * a Stripe failure while Stripe kept billing. The assertions below are the
     * same ones; only the request and the verification stub are new. The full
     * new contract lives in route-patch-free-cancel-safety.test.ts.
     */
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );

    expect(res.status).toBe(200);
    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith("u-1");
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ stripeSubscriptionId: null }),
      }),
    );
  });

  it("leaves non-plan fields alone — a paying customer's alert opt-out still saves", async () => {
    const res = await PATCH(patchReq({ userId: "u-1", emailOnOpsAlerts: false }));

    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "u-1" },
      data: { emailOnOpsAlerts: false },
    });
  });
});
