/**
 * AREA stripe (Inc 9) — ADVERSARIAL integration tests for the Ultra-approve
 * legacy-subscription cancel.
 *
 * Unlike route.test.ts (which mocks the cancel helper), these tests run the
 * REAL lib/ultra/cancel-legacy-subscription against a mocked Stripe client,
 * so they pin the actual route→helper→Stripe wiring:
 *   - approve with an active legacy sub cancels EXACTLY that sub id
 *     (prorate:false), never a different one, and only AFTER the DB tx;
 *   - approve with no sub and no customer makes ZERO Stripe calls;
 *   - a Stripe outage still approves (200 APPROVED, plan flipped first),
 *     fires the alert EXACTLY once, and sends the decision email;
 *   - a second approve (already-APPROVED app, billing pointers cleared) does
 *     NOT re-cancel anything — and never touches the VA-warmup add-on sub;
 *   - the sentinel fallback cancels only PLAN subs and the guarded cleanup
 *     WHERE pins the canceled id (no blanket clear).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const findUniqueMock = vi.hoisted(() => vi.fn());
const userUpdateManyMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  ultraApplication: { update: vi.fn() },
  user: { update: vi.fn() },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<void>) => fn(txMock)),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraApplication: { findUnique: (...a: unknown[]) => findUniqueMock(...a) },
    user: { updateMany: (...a: unknown[]) => userUpdateManyMock(...a) },
    $transaction: (fn: (tx: typeof txMock) => Promise<void>) =>
      transactionMock(fn),
  },
}));

const sendEmailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/ultra-application", () => ({
  sendUltraApplicationEmail: (...a: unknown[]) => sendEmailMock(...a),
}));

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => recordAlertMock(...a),
}));

const notifyAdminsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify-admins", () => ({
  notifyAdminsInApp: (...a: unknown[]) => notifyAdminsMock(...a),
}));

// REAL cancel helper + mocked Stripe client underneath it.
const stripeCancelMock = vi.hoisted(() => vi.fn());
const stripeListMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: {
      cancel: (...a: unknown[]) => stripeCancelMock(...a),
      list: (...a: unknown[]) => stripeListMock(...a),
    },
  }),
  // Env-driven warmup price ids are unset in tests — deterministic mirror.
  isWarmupPriceId: (priceId: string | null | undefined) =>
    priceId === "price_warmup",
}));

// lib/plan transitively imports next-auth/prisma — mirror the two trivial
// exports the helper uses (lib/plan.ts:38 and :121-125), byte-faithful.
vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { PATCH } from "../route";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

const baseApp = {
  id: "app-1",
  userId: "u-creator",
  status: "PENDING",
  notes: null,
  user: {
    id: "u-creator",
    email: "creator@test.com",
    name: "Creator",
    role: "CREATOR",
    plan: "PRO",
    stripeCustomerId: "cus_legacy",
    stripeSubscriptionId: "sub_legacy_123",
  },
};

function makeReq(body: unknown, id = "app-1"): NextRequest {
  return new NextRequest(
    `http://localhost/api/admin/ultra/applications/${id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

const ctx = { params: Promise.resolve({ id: "app-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  requireAdminMock.mockResolvedValue({ userId: "admin-9", error: null });
  findUniqueMock.mockResolvedValue(baseApp);
  transactionMock.mockImplementation(async (fn) => fn(txMock));
  stripeCancelMock.mockResolvedValue({});
  stripeListMock.mockResolvedValue({ data: [] });
  userUpdateManyMock.mockResolvedValue({ count: 1 });
});

describe("approve WITH an active legacy sub (real helper, mocked Stripe)", () => {
  it("cancels EXACTLY the legacy sub id with prorate:false, after the ULTRA flip committed", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });

    // Exactly ONE Stripe cancel, targeting the legacy sub — never anything else.
    expect(stripeCancelMock).toHaveBeenCalledTimes(1);
    expect(stripeCancelMock).toHaveBeenCalledWith("sub_legacy_123", {
      prorate: false,
    });
    // Direct-id path must never fall back to a customer-wide list (which
    // could sweep up the warmup add-on).
    expect(stripeListMock).not.toHaveBeenCalled();

    // Hard rail: the Stripe call runs OUTSIDE and AFTER the DB transaction.
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
    });
    expect(txMock.user.update.mock.invocationCallOrder[0]).toBeLessThan(
      stripeCancelMock.mock.invocationCallOrder[0],
    );
    expect(transactionMock.mock.invocationCallOrder[0]).toBeLessThan(
      stripeCancelMock.mock.invocationCallOrder[0],
    );

    // Guarded billing cleanup: WHERE pins the exact canceled id, data clears
    // pointers only — the plan column must NOT appear.
    expect(userUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(userUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "u-creator", stripeSubscriptionId: "sub_legacy_123" },
      data: {
        stripeSubscriptionId: null,
        stripePriceId: null,
        planExpiresAt: null,
      },
    });

    // Success path: no alert noise, decision email exactly once.
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("approve WITHOUT any subscription", () => {
  it("still approves, makes ZERO Stripe calls, and clears nothing", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: {
        ...baseApp.user,
        plan: "FREE",
        stripeCustomerId: null,
        stripeSubscriptionId: null,
      },
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
    });
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("Stripe API failure during approve", () => {
  it("plan still flips (tx committed first), 200 APPROVED, alert fired EXACTLY once, email still sent", async () => {
    stripeCancelMock.mockRejectedValueOnce(
      new Error("Stripe API is unreachable"),
    );

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    // Approval must never be blocked by Stripe.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });

    // The ULTRA flip committed BEFORE the failing Stripe call.
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
    });
    expect(txMock.user.update.mock.invocationCallOrder[0]).toBeLessThan(
      stripeCancelMock.mock.invocationCallOrder[0],
    );

    // No billing cleanup — the sub is still live in Stripe.
    expect(userUpdateManyMock).not.toHaveBeenCalled();

    // Alert EXACTLY once, with the real error message and full context.
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        context: expect.objectContaining({
          userId: "u-creator",
          subscriptionId: "sub_legacy_123",
          customerId: "cus_legacy",
          error: "Stripe API is unreachable",
        }),
      }),
    );
    expect(notifyAdminsMock).toHaveBeenCalledTimes(1);

    // Decision email is not sacrificed to the Stripe failure.
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("customer-list failure on the fallback path also alerts once and still approves", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, stripeSubscriptionId: null },
    });
    stripeListMock.mockRejectedValueOnce(new Error("list blew up"));

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        context: expect.objectContaining({ error: "list blew up" }),
      }),
    );
    expect(notifyAdminsMock).toHaveBeenCalledTimes(1);
  });
});

describe("approve idempotency — second approve does NOT re-cancel", () => {
  it("re-approving an already-APPROVED app (billing pointers cleared) cancels nothing and spares the warmup add-on", async () => {
    // State after the first approve: plan ULTRA, sub pointer nulled by the
    // guarded cleanup; the customer's only remaining active Stripe sub is the
    // VA-warmup ADD-ON.
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      status: "APPROVED",
      user: {
        ...baseApp.user,
        plan: "ULTRA",
        stripeSubscriptionId: null,
      },
    });
    stripeListMock.mockResolvedValueOnce({
      data: [
        {
          id: "sub_warmup_addon",
          items: { data: [{ price: { id: "price_warmup" } }] },
        },
      ],
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });

    // Null sub pointer → fallback list runs, scoped to this customer only.
    expect(stripeListMock).toHaveBeenCalledTimes(1);
    expect(stripeListMock).toHaveBeenCalledWith({
      customer: "cus_legacy",
      status: "active",
      limit: 10,
    });
    // NOTHING gets re-canceled — and the warmup add-on survives.
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});

describe("sentinel fallback path (operator-granted user with a stray paid sub)", () => {
  it("cancels only the PLAN sub from the customer list; cleanup WHERE pins the canceled id, not a blanket clear", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, stripeSubscriptionId: "admin-override" },
    });
    stripeListMock.mockResolvedValueOnce({
      data: [
        {
          id: "sub_stray_plan",
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
        {
          id: "sub_warmup_addon",
          items: { data: [{ price: { id: "price_warmup" } }] },
        },
      ],
    });
    // Real DB semantics: the stored pointer is the sentinel, so a WHERE
    // pinned to the canceled id matches no rows — the sentinel survives.
    userUpdateManyMock.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(stripeCancelMock).toHaveBeenCalledTimes(1);
    expect(stripeCancelMock).toHaveBeenCalledWith("sub_stray_plan", {
      prorate: false,
    });
    expect(userUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(userUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "u-creator", stripeSubscriptionId: "sub_stray_plan" },
      data: {
        stripeSubscriptionId: null,
        stripePriceId: null,
        planExpiresAt: null,
      },
    });
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});
