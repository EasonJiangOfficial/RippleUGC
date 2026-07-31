/**
 * AREA stripe — ADVERSARIAL guard that the Ultra-approve legacy-subscription
 * cancel STAYS DELETED (spec Q17).
 *
 * ═══ THIS FILE ASSERTED THE EXACT OPPOSITE UNTIL Q17 ═══════════════════════
 * It used to pin the route→helper→Stripe wiring for a cancel: approve with an
 * active legacy sub RETRIEVES + verifies (customer + legacy price) then cancels
 * EXACTLY that sub id, only after the DB claim and the `plan: "ULTRA"` flip.
 * That behaviour was correct while approval MOVED the creator onto an
 * operator-granted tier — the PRO/MAX subscription paid for something the
 * creator was leaving, so leaving it running would double-bill them.
 *
 * Q17 deleted the tier and re-implemented its entitlements in PRO and MAX. The
 * creator's subscription is now precisely what pays for the managed service, so
 * the same cancel would CANCEL A PAYING CUSTOMER'S SUBSCRIPTION and strip the
 * entitlements the approval exists to grant. `lib/ultra/cancel-legacy-
 * subscription.ts` is deleted; approve touches no billing field at all.
 *
 * ⛔ THIS IS NOT A DEAD FILE. Restoring the cancel is a plausible mistake (the
 * route is still called "ultra/applications", and the code is in git history),
 * and the blast radius is a live subscription. So the suite is inverted rather
 * than dropped: it drives the SAME approve flows, with a Stripe client wired in
 * and a legacy-looking `sub_` id on the applicant, and asserts NOTHING is ever
 * called on it. Everything that was NOT billing — the compare-and-set claim,
 * the 409 on replay, the platform-org attach, the decision email, the
 * email-failure alert — is still asserted exactly as before.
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
  ultraApplication: { updateMany: vi.fn() },
  // The approve path now attaches the creator to the Ripple platform org via
  // getOrCreatePlatformOrg (REAL): user.findFirst/update/create + a membership
  // upsert. The brandId stamp is an in-tx CAS via user.updateMany (J10-1d). See
  // lib/platform-org.ts.
  user: {
    update: vi.fn(),
    updateMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  brandMembership: { upsert: vi.fn() },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraApplication: { findUnique: (...a: unknown[]) => findUniqueMock(...a) },
    user: { updateMany: (...a: unknown[]) => userUpdateManyMock(...a) },
    $transaction: (fn: (tx: typeof txMock) => Promise<unknown>) =>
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
const stripeRetrieveMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: {
      cancel: (...a: unknown[]) => stripeCancelMock(...a),
      list: (...a: unknown[]) => stripeListMock(...a),
      retrieve: (...a: unknown[]) => stripeRetrieveMock(...a),
    },
  }),
  // Deterministic mirror — env-driven real ids are unset in tests. Legacy
  // PRO/MAX plan prices start "price_pro"/"price_max"; Ultra + warmup are not.
  isLegacyPlanPriceId: (priceId: string | null | undefined) =>
    typeof priceId === "string" &&
    (priceId.startsWith("price_pro") || priceId.startsWith("price_max")),
}));

// lib/plan transitively imports next-auth/prisma — mirror the two trivial
// exports the helper uses (lib/plan.ts:38 and :121-125), byte-faithful.
vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { PATCH } from "../route";
import { ALERT_CODES } from "@/lib/alerts/registry";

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
    // Already on the platform org by default → the approve attach never stamps
    // brandId, so existing user.update assertions are unaffected. Membership
    // upsert (idempotent) still runs, separate from user.update.
    brandId: "platform-org",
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
  // Claim wins; the plan flip returns POST-CLAIM billing pointers.
  txMock.ultraApplication.updateMany.mockResolvedValue({ count: 1 });
  txMock.user.update.mockResolvedValue({
    stripeCustomerId: "cus_legacy",
    stripeSubscriptionId: "sub_legacy_123",
  });
  // brandId stamp CAS (updateMany WHERE brandId:null) — irrelevant to these
  // Stripe-focused assertions, but must be a function on the approve path.
  txMock.user.updateMany.mockResolvedValue({ count: 1 });
  // Platform org already exists + flagged → getOrCreatePlatformOrg returns it
  // (path a: no create, no stamp). Membership upsert is idempotent.
  txMock.user.findFirst.mockResolvedValue({ id: "platform-org", isPlatformOrg: true });
  txMock.user.create.mockResolvedValue({ id: "platform-org", isPlatformOrg: true });
  txMock.brandMembership.upsert.mockResolvedValue({ id: "mem-1" });
  // Direct-path retrieve returns a sub owned by the creator on a legacy price.
  // status is ALWAYS present on a real Stripe subscription; the cancel path
  // only proceeds for a still-billable status (CANCELABLE_STATUSES).
  stripeRetrieveMock.mockResolvedValue({
    id: "sub_legacy_123",
    customer: "cus_legacy",
    status: "active",
    items: { data: [{ price: { id: "price_pro" } }] },
  });
  stripeCancelMock.mockResolvedValue({});
  stripeListMock.mockResolvedValue({ data: [] });
  userUpdateManyMock.mockResolvedValue({ count: 1 });
});

describe("approve NEVER touches Stripe (spec Q17 — the cancel is deleted)", () => {
  it("an applicant with an ACTIVE legacy sub is approved with ZERO Stripe calls", async () => {
    // The fixture is the worst case the old code existed for: a real `sub_` id
    // on a legacy PRO price, with a Stripe client wired and ready to answer.
    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });

    // ⛔ The whole point: not a retrieve, not a list, not a cancel.
    expect(stripeRetrieveMock).not.toHaveBeenCalled();
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(stripeCancelMock).not.toHaveBeenCalled();
    // …and no post-cancel billing cleanup write either.
    expect(userUpdateManyMock).not.toHaveBeenCalled();
  });

  it("approve writes NO plan and NO billing field on the creator row", async () => {
    await PATCH(makeReq({ action: "approve" }), ctx);

    // The only in-tx user write the approve may make is the brandId attach CAS
    // (platform org). It must carry no plan and no Stripe pointer.
    for (const call of txMock.user.update.mock.calls) {
      const data = (call[0] as { data?: Record<string, unknown> }).data ?? {};
      expect(data).not.toHaveProperty("plan");
      expect(data).not.toHaveProperty("stripeSubscriptionId");
      expect(data).not.toHaveProperty("stripeCustomerId");
    }
    for (const call of txMock.user.updateMany.mock.calls) {
      const data = (call[0] as { data?: Record<string, unknown> }).data ?? {};
      expect(data).not.toHaveProperty("plan");
      expect(data).not.toHaveProperty("stripeSubscriptionId");
      expect(data).not.toHaveProperty("stripeCustomerId");
    }
  });

  it("a PRO applicant with NO subscription is approved identically (no special case survived)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: {
        ...baseApp.user,
        plan: "PRO",
        stripeSubscriptionId: null,
        stripeCustomerId: null,
      },
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(stripeListMock).not.toHaveBeenCalled();
    // The old code raised a WARN alert here ("prior PRO plan but nothing to
    // cancel"). With no cancel there is nothing to warn about, so the only
    // alert path left on a successful approve is email failure.
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("the operator-sentinel applicant is approved with no fallback customer scan", async () => {
    // 'admin-override' used to trigger the customer-list FALLBACK scan, which
    // hunted the customer's other subscriptions for a legacy plan sub. That scan
    // is the most dangerous piece of the deleted subsystem — it could reach a
    // subscription the application never named.
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: {
        ...baseApp.user,
        stripeSubscriptionId: "admin-override",
        stripeCustomerId: "cus_legacy",
      },
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(stripeCancelMock).not.toHaveBeenCalled();
  });
});

describe("everything that was NOT billing still works", () => {
  it("approve attaches the platform org membership and sends the decision email", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("email enqueue failure does NOT undo a committed approval — 200 + alert (round-4 [3.3])", async () => {
    sendEmailMock.mockRejectedValueOnce(new Error("provider down"));

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
        context: expect.objectContaining({ decision: "APPROVED" }),
      }),
    );
  });

  it("email failure on a REJECT still returns 200 and alerts", async () => {
    sendEmailMock.mockRejectedValueOnce(new Error("provider down"));

    const res = await PATCH(makeReq({ action: "reject" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "REJECTED" });
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(stripeRetrieveMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
        context: expect.objectContaining({ decision: "REJECTED" }),
      }),
    );
  });
});

describe("approve idempotency — a second approve is refused by the claim", () => {
  it("re-approving an already-decided app (claim count 0) → 409 and ZERO side effects", async () => {
    // findUnique still returns the (now decided) application, but the
    // pre-decision-guarded claim matches 0 rows.
    findUniqueMock.mockResolvedValueOnce({ ...baseApp, status: "APPROVED" });
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(409);
    // NOTHING re-runs: no org attach, no Stripe, no cleanup/alert, no email.
    expect(txMock.brandMembership.upsert).not.toHaveBeenCalled();
    expect(stripeRetrieveMock).not.toHaveBeenCalled();
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});
