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
  user: { update: vi.fn() },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
);
const sendEmailMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraApplication: { findUnique: (...a: unknown[]) => findUniqueMock(...a) },
    user: { updateMany: (...a: unknown[]) => userUpdateManyMock(...a) },
    $transaction: (fn: (tx: typeof txMock) => Promise<unknown>) =>
      transactionMock(fn),
  },
}));

vi.mock("@/lib/email/ultra-application", () => ({
  sendUltraApplicationEmail: (...a: unknown[]) => sendEmailMock(...a),
}));

// Legacy-sub cancel helper (Inc 9) — mocked so tests control ok/failure paths.
const cancelLegacyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ultra/cancel-legacy-subscription", () => ({
  cancelLegacyStripeSubscription: (...a: unknown[]) => cancelLegacyMock(...a),
}));

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => recordAlertMock(...a),
}));

const notifyAdminsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify-admins", () => ({
  notifyAdminsInApp: (...a: unknown[]) => notifyAdminsMock(...a),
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
    plan: "MAX",
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_legacy",
  },
};

function makeReq(body: unknown, id = "app-1"): NextRequest {
  return new NextRequest(`http://localhost/api/admin/ultra/applications/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  findUniqueMock.mockResolvedValue(baseApp);
  transactionMock.mockImplementation(async (fn) => fn(txMock));
  // Claim wins by default (PENDING → decided).
  txMock.ultraApplication.updateMany.mockResolvedValue({ count: 1 });
  // The plan flip returns the user's POST-CLAIM billing pointers (the route
  // reads them off the update to drive the cancel on fresh data).
  txMock.user.update.mockResolvedValue({
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_legacy",
  });
  cancelLegacyMock.mockResolvedValue({ ok: true, canceled: ["sub_legacy"] });
  userUpdateManyMock.mockResolvedValue({ count: 1 });
});

describe("PATCH /api/admin/ultra/applications/[id]", () => {
  it("approves: sets plan ULTRA + trialDecisionMade and sends email", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("claims the decision via compare-and-set on PENDING status", async () => {
    await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(txMock.ultraApplication.updateMany).toHaveBeenCalledTimes(1);
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(call.where).toMatchObject({ id: "app-1", status: "PENDING" });
  });

  it("rejects brand org applicants with 400", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, role: "BRAND" },
    });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(400);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(cancelLegacyMock).not.toHaveBeenCalled();
  });

  it("waitlists without changing plan", async () => {
    const res = await PATCH(makeReq({ action: "waitlist" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH approve — idempotency (compare-and-set claim, Inc 9 hardening)", () => {
  it("a SECOND approve (claim count 0) → 409 and re-runs NOTHING", async () => {
    // The application was already decided by a prior/concurrent call — the
    // PENDING-guarded updateMany matches 0 rows.
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(409);
    // Winning-claim side effects must NOT re-run for the loser.
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("double-click approve: cancel runs EXACTLY once and exactly one email across a win + a no-op", async () => {
    // First call wins (default count 1); second finds count 0.
    txMock.ultraApplication.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const first = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    const second = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    // Across BOTH calls: one Stripe cancel, one decision email.
    expect(cancelLegacyMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH approve — legacy Stripe subscription cancel (Inc 9)", () => {
  it("cancels the legacy sub AFTER the tx commits (post-claim billing) and clears billing fields (plan untouched)", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);

    // Cancel targets the POST-CLAIM billing pointers returned by the plan flip.
    expect(cancelLegacyMock).toHaveBeenCalledTimes(1);
    expect(cancelLegacyMock).toHaveBeenCalledWith({
      userId: "u-creator",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });
    // Stripe call must happen OUTSIDE the DB tx: the transaction commits first.
    expect(transactionMock.mock.invocationCallOrder[0]).toBeLessThan(
      cancelLegacyMock.mock.invocationCallOrder[0],
    );

    // Guarded cleanup: WHERE pins the canceled sub id; data clears billing
    // pointers and MUST NOT contain a plan key.
    expect(userUpdateManyMock).toHaveBeenCalledTimes(1);
    const call = userUpdateManyMock.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(call.where).toEqual({
      id: "u-creator",
      stripeSubscriptionId: "sub_legacy",
    });
    expect(call.data).toEqual({
      stripeSubscriptionId: null,
      stripePriceId: null,
      planExpiresAt: null,
    });
    expect("plan" in call.data).toBe(false);

    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
  });

  it("skips billing cleanup entirely when nothing was canceled (sentinel / no sub)", async () => {
    txMock.user.update.mockResolvedValueOnce({
      stripeCustomerId: null,
      stripeSubscriptionId: "admin-override",
    });
    cancelLegacyMock.mockResolvedValueOnce({ ok: true, canceled: [] });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(cancelLegacyMock).toHaveBeenCalledWith({
      userId: "u-creator",
      stripeCustomerId: null,
      stripeSubscriptionId: "admin-override",
    });
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("Stripe failure: still 200, plan flipped, alert (entity-scoped) + admin notify fired, email still sent", async () => {
    cancelLegacyMock.mockResolvedValueOnce({ ok: false, error: "stripe down" });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; status: string };
    expect(json.ok).toBe(true);
    expect(json.status).toBe("APPROVED");

    // The approval tx already committed (plan flipped) BEFORE Stripe ran.
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
    });

    // No billing cleanup on failure — the sub is still live in Stripe.
    expect(userUpdateManyMock).not.toHaveBeenCalled();

    // Alert EXACTLY once, entity-scoped to the creator so different users'
    // failures never dedupe-overwrite each other, with post-claim context.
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
          subscriptionId: "sub_legacy",
          customerId: "cus_1",
          error: "stripe down",
        }),
      }),
    );
    expect(notifyAdminsMock).toHaveBeenCalledTimes(1);

    // Decision email still goes out after the Stripe failure.
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("reject never touches Stripe", async () => {
    const res = await PATCH(makeReq({ action: "reject" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("waitlist never touches Stripe", async () => {
    const res = await PATCH(makeReq({ action: "waitlist" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
  });
});
