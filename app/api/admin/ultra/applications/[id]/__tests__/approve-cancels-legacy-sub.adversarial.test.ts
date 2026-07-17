/**
 * AREA stripe (Inc 9) — ADVERSARIAL integration tests for the Ultra-approve
 * legacy-subscription cancel.
 *
 * Unlike route.test.ts (which mocks the cancel helper), these tests run the
 * REAL lib/ultra/cancel-legacy-subscription against a mocked Stripe client,
 * so they pin the actual route→helper→Stripe wiring:
 *   - approve with an active legacy sub RETRIEVES + verifies (customer + legacy
 *     price) then cancels EXACTLY that sub id (prorate:false), only AFTER the
 *     DB claim + plan flip, using POST-CLAIM billing pointers;
 *   - approve with no sub and no customer makes ZERO Stripe calls;
 *   - a Stripe outage still approves (200 APPROVED, plan flipped first),
 *     fires the entity-scoped alert EXACTLY once, and sends the decision email;
 *   - a SECOND approve of an already-decided app is refused by the PENDING
 *     compare-and-set claim (409) and makes ZERO Stripe calls / no re-cancel;
 *   - the sentinel fallback cancels only the legacy PLAN sub (Ultra sub +
 *     warmup add-on survive) and the guarded cleanup WHERE pins the canceled id.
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

describe("approve WITH an active legacy sub (real helper, mocked Stripe)", () => {
  it("retrieves + verifies then cancels EXACTLY the legacy sub id, after the ULTRA flip committed", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });

    // The stored id is verified via retrieve BEFORE any cancel.
    expect(stripeRetrieveMock).toHaveBeenCalledWith("sub_legacy_123");
    // Exactly ONE Stripe cancel, targeting the legacy sub — never anything else.
    expect(stripeCancelMock).toHaveBeenCalledTimes(1);
    expect(stripeCancelMock).toHaveBeenCalledWith("sub_legacy_123", {
      prorate: false,
    });
    // S4: the customer-wide scan ALWAYS runs after the direct pointer (to catch
    // a coexisting billable legacy sub); here it finds nothing (empty list) and
    // the warmup add-on / Ultra sub are excluded by the legacy-price allowlist.
    expect(stripeListMock).toHaveBeenCalledTimes(1);

    // Hard rail: the Stripe call runs OUTSIDE and AFTER the DB transaction.
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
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

  it("protects a FOREIGN-customer pointer but the scan still cancels the creator's coexisting legacy sub (S4)", async () => {
    // The stored pointer belongs to a DIFFERENT customer → it must NEVER be
    // canceled. The old code returned ok:false early here, MISSING the
    // creator's own coexisting billable legacy sub. Now the customer-wide scan
    // runs and cancels it; the foreign pointer stays untouched.
    stripeRetrieveMock.mockResolvedValueOnce({
      id: "sub_legacy_123",
      customer: "cus_someone_else",
      status: "active",
      items: { data: [{ price: { id: "price_pro" } }] },
    });
    stripeListMock.mockResolvedValueOnce({
      data: [
        {
          id: "sub_coexisting_legacy",
          status: "active",
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      ],
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    // The creator's real legacy sub is canceled; the foreign pointer is not.
    expect(stripeCancelMock).toHaveBeenCalledExactlyOnceWith(
      "sub_coexisting_legacy",
      { prorate: false },
    );
    expect(stripeCancelMock).not.toHaveBeenCalledWith("sub_legacy_123", {
      prorate: false,
    });
    // cancelResult.ok:true with a canceled id → no refusal ERROR alert, and the
    // guarded cleanup pins the canceled id (which is not the stored pointer, so
    // it matches 0 rows — the stored pointer survives, correctly).
    expect(userUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "u-creator", stripeSubscriptionId: "sub_coexisting_legacy" },
      data: {
        stripeSubscriptionId: null,
        stripePriceId: null,
        planExpiresAt: null,
      },
    });
    expect(recordAlertMock).not.toHaveBeenCalled();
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
    txMock.user.update.mockResolvedValueOnce({
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    expect(txMock.user.update).toHaveBeenCalled();
    expect(stripeRetrieveMock).not.toHaveBeenCalled();
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("Stripe API failure during approve", () => {
  it("plan still flips (tx committed first), 200 APPROVED, entity-scoped alert fired EXACTLY once, email still sent", async () => {
    stripeCancelMock.mockRejectedValueOnce(
      new Error("Stripe API is unreachable"),
    );

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    // Approval must never be blocked by Stripe.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });

    // The ULTRA flip committed BEFORE the failing Stripe call.
    expect(txMock.user.update.mock.invocationCallOrder[0]).toBeLessThan(
      stripeCancelMock.mock.invocationCallOrder[0],
    );

    // No billing cleanup — the sub is still live in Stripe.
    expect(userUpdateManyMock).not.toHaveBeenCalled();

    // Alert EXACTLY once, entity-scoped to the creator, with the real error.
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityType: "user",
        entityId: "u-creator",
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
    txMock.user.update.mockResolvedValueOnce({
      stripeCustomerId: "cus_legacy",
      stripeSubscriptionId: null,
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

describe("decision email failure must NOT undo a committed approval — round-4 [3.3]", () => {
  it("email enqueue throws AFTER the ULTRA flip + cancel → still 200 APPROVED, alert fired, cancel NOT re-run", async () => {
    // A transient DB blip in the outbox insert re-throws from enqueueEmail. The
    // decision + legacy-sub cancel already committed; a 500 here would be a lie
    // (a re-PATCH 409s "already decided" with NO email retry), so the route must
    // swallow the email failure, alert, and return the committed 200.
    sendEmailMock.mockRejectedValueOnce(new Error("outbox insert deadlock"));

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    // The legacy sub was still canceled exactly once (billing state correct).
    expect(stripeCancelMock).toHaveBeenCalledTimes(1);
    // The email failure is surfaced as an alert, not a 500.
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
        source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
        entityType: "user",
        entityId: "u-creator",
        context: expect.objectContaining({
          decision: "APPROVED",
          error: "outbox insert deadlock",
        }),
      }),
    );
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("email failure on a REJECT (no Stripe path) still returns 200 and alerts", async () => {
    sendEmailMock.mockRejectedValueOnce(new Error("provider down"));

    const res = await PATCH(makeReq({ action: "reject" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "REJECTED" });
    // Reject never touches Stripe.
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

describe("approve found-nothing is NOT silent success (Codex finding — WARN)", () => {
  it("prior PRO plan but the paginated cancel found NO legacy sub → WARN alert, still 200 APPROVED", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, plan: "PRO", stripeSubscriptionId: null },
    });
    txMock.user.update.mockResolvedValueOnce({
      stripeCustomerId: "cus_legacy",
      stripeSubscriptionId: null,
    });
    // The customer holds only an Ultra sub — nothing on a legacy PLAN price.
    stripeListMock.mockResolvedValueOnce({
      data: [
        {
          id: "sub_ultra_new",
          status: "active",
          items: { data: [{ price: { id: "price_ultra" } }] },
        },
      ],
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    // Nothing cancelable, but a PAYING approvee with no live sub is an anomaly.
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityType: "user",
        entityId: "u-creator",
        context: expect.objectContaining({ priorPlan: "PRO" }),
      }),
    );
  });

  it("prior FREE plan with nothing to cancel → NO WARN (no false positive)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: {
        ...baseApp.user,
        plan: "FREE",
        stripeCustomerId: null,
        stripeSubscriptionId: null,
      },
    });
    txMock.user.update.mockResolvedValueOnce({
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});

describe("approve idempotency — a second approve is refused by the claim", () => {
  it("re-approving an already-decided app (claim count 0) → 409 and ZERO Stripe calls", async () => {
    // findUnique still returns the (now non-PENDING) application, but the
    // PENDING-guarded claim matches 0 rows.
    findUniqueMock.mockResolvedValueOnce({ ...baseApp, status: "APPROVED" });
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(409);
    // NOTHING re-runs: no plan flip, no retrieve/list/cancel, no cleanup/alert.
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(stripeRetrieveMock).not.toHaveBeenCalled();
    expect(stripeListMock).not.toHaveBeenCalled();
    expect(stripeCancelMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("sentinel fallback path (operator-granted user with a stray paid sub)", () => {
  it("cancels only the legacy PLAN sub from the customer list; Ultra sub + warmup survive; cleanup WHERE pins the canceled id", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, stripeSubscriptionId: "admin-override" },
    });
    txMock.user.update.mockResolvedValueOnce({
      stripeCustomerId: "cus_legacy",
      stripeSubscriptionId: "admin-override",
    });
    stripeListMock.mockResolvedValueOnce({
      data: [
        {
          id: "sub_stray_plan",
          status: "active",
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
        {
          id: "sub_ultra_new",
          status: "active",
          items: { data: [{ price: { id: "price_ultra" } }] },
        },
        {
          id: "sub_warmup_addon",
          status: "active",
          items: { data: [{ price: { id: "price_warmup" } }] },
        },
      ],
    });
    // Real DB semantics: the stored pointer is the sentinel, so a WHERE
    // pinned to the canceled id matches no rows — the sentinel survives.
    userUpdateManyMock.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), ctx);

    expect(res.status).toBe(200);
    // Sentinel is not a real sub_ id → no direct retrieve, fallback list only.
    expect(stripeRetrieveMock).not.toHaveBeenCalled();
    expect(stripeCancelMock).toHaveBeenCalledTimes(1);
    expect(stripeCancelMock).toHaveBeenCalledWith("sub_stray_plan", {
      prorate: false,
    });
    expect(stripeCancelMock).not.toHaveBeenCalledWith("sub_ultra_new", {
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
