import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// (J10-1) The creator-lifecycle lock is mocked so tests can assert it is acquired
// ONLY on the approve branch (reject/waitlist take none). The real helper skips on
// a tx without $executeRaw (the txMock below has none), so spying on it makes the
// per-branch acquisition observable.
const lifecycleLockMock = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
vi.mock("@/lib/creator-lifecycle-lock", () => ({
  acquireCreatorLifecycleLock: (...a: unknown[]) => lifecycleLockMock(...a),
}));

const findUniqueMock = vi.hoisted(() => vi.fn());
const userUpdateManyMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  ultraApplication: { updateMany: vi.fn() },
  // getOrCreatePlatformOrg (REAL) runs on the approve path: user.findFirst
  // (flagged/"Ripple" probes), user.update (stamp), user.create (lazy create);
  // brandMembership.upsert attaches the creator to the platform org. The brandId
  // stamp is an in-tx CAS via user.updateMany (J10-1d).
  user: {
    update: vi.fn(),
    updateMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  brandMembership: { upsert: vi.fn() },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(
    async (fn: (tx: typeof txMock) => Promise<unknown>, ..._rest: unknown[]) =>
      fn(txMock),
  ),
);
const sendEmailMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraApplication: { findUnique: (...a: unknown[]) => findUniqueMock(...a) },
    user: { updateMany: (...a: unknown[]) => userUpdateManyMock(...a) },
    // Forward BOTH args (callback + options) so tests can pin the tx budget
    // options the route now passes (J10-1: { timeout, maxWait }).
    $transaction: (fn: (tx: typeof txMock) => Promise<unknown>, opts?: unknown) =>
      transactionMock(fn, opts),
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
    // Already on the platform org by default → the approve attach never stamps
    // brandId, so the existing user.update call-count-1 assertions hold. The
    // membership upsert (idempotent) still runs but is separate from user.update.
    brandId: "platform-org",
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
  // brandId stamp CAS (updateMany WHERE brandId:null) — matches 1 row by default
  // (creator had no org yet). Tests override to {count:0} to model an org set
  // concurrently after the pre-tx snapshot.
  txMock.user.updateMany.mockResolvedValue({ count: 1 });
  // Platform org already exists + flagged → getOrCreatePlatformOrg returns it
  // with NO create/stamp (path a). Membership upsert is a no-op-ish idempotent.
  txMock.user.findFirst.mockResolvedValue({ id: "platform-org", isPlatformOrg: true });
  txMock.user.create.mockResolvedValue({ id: "platform-org", isPlatformOrg: true });
  txMock.brandMembership.upsert.mockResolvedValue({ id: "mem-1" });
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

  it("approve claims via compare-and-set from BOTH pre-decision statuses (PENDING + WAITLISTED)", async () => {
    await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(txMock.ultraApplication.updateMany).toHaveBeenCalledTimes(1);
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    // Decided statuses (APPROVED/REJECTED) must NOT be claimable — the claim
    // enumerates exactly the two pre-decision statuses.
    expect(call.where).toEqual({
      id: "app-1",
      status: { in: ["PENDING", "WAITLISTED"] },
    });
  });

  it("reject claims from BOTH pre-decision statuses too", async () => {
    await PATCH(makeReq({ action: "reject" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(call.where).toEqual({
      id: "app-1",
      status: { in: ["PENDING", "WAITLISTED"] },
    });
  });

  it("waitlist claims from PENDING ONLY (waitlisting a waitlisted app can never match)", async () => {
    await PATCH(makeReq({ action: "waitlist" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(call.where).toEqual({ id: "app-1", status: { in: ["PENDING"] } });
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

describe("PATCH — WAITLISTED applications stay decidable (round-3 HIGH fix)", () => {
  // The apply route creates qualified applicants directly at WAITLISTED and
  // the admin Waitlist button parks apps there. This PATCH is the ONLY
  // plan:"ULTRA" write path — WAITLISTED must never be terminal.
  const waitlistedApp = { ...baseApp, status: "WAITLISTED" };

  it("WAITLISTED → approve succeeds: claim matches, plan flips, reviewedAt + reviewer stamped", async () => {
    findUniqueMock.mockResolvedValueOnce(waitlistedApp);
    // count:1 — the { in: [PENDING, WAITLISTED] } claim matches the row.
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "APPROVED" });
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(call.where).toEqual({
      id: "app-1",
      status: { in: ["PENDING", "WAITLISTED"] },
    });
    expect(call.data).toMatchObject({
      status: "APPROVED",
      reviewedAt: expect.any(Date),
      reviewedByAdminId: "admin-1",
    });
    // The winning claim flips the plan exactly like a PENDING approve.
    expect(txMock.user.update).toHaveBeenCalledTimes(1);
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
    });
    expect(cancelLegacyMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "APPROVED" }),
    );
  });

  it("WAITLISTED → reject succeeds: reviewedAt stamped, NO plan flip, decision email sent", async () => {
    findUniqueMock.mockResolvedValueOnce(waitlistedApp);
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await PATCH(makeReq({ action: "reject" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "REJECTED" });
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data).toMatchObject({
      status: "REJECTED",
      reviewedAt: expect.any(Date),
      reviewedByAdminId: "admin-1",
    });
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "REJECTED" }),
    );
  });

  it("APPROVED → approve is still 409 (decided rows can't match the claim) and writes NOTHING else", async () => {
    findUniqueMock.mockResolvedValueOnce({ ...baseApp, status: "APPROVED" });
    // Decided row: the pre-decision-status claim matches 0 rows.
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(409);
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
  });

  it("REJECTED → reject is still 409 and writes NOTHING else", async () => {
    findUniqueMock.mockResolvedValueOnce({ ...baseApp, status: "REJECTED" });
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "reject" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(409);
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("WAITLISTED → waitlist is a 409 no-op (PENDING-only claim finds count 0) with no email", async () => {
    findUniqueMock.mockResolvedValueOnce(waitlistedApp);
    // The waitlist claim is PENDING-only, so a WAITLISTED row matches 0.
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "waitlist" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(409);
    const call = txMock.ultraApplication.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(call.where).toEqual({ id: "app-1", status: { in: ["PENDING"] } });
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("double-approve race on a WAITLISTED app: loser (count 0) → 409, cancel + email run EXACTLY once", async () => {
    findUniqueMock.mockResolvedValue(waitlistedApp);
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
    expect(txMock.user.update).toHaveBeenCalledTimes(1);
    expect(cancelLegacyMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    findUniqueMock.mockResolvedValue(baseApp);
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

describe("PATCH approve — Ripple platform-org attach (Ultra creators belong to Ripple)", () => {
  it("(19) approve attaches the creator to the platform org: membership upserted + brandId stamped via in-tx CAS when null", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, brandId: null },
    });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.brandMembership.upsert).toHaveBeenCalledWith({
      where: {
        brandId_creatorId: { brandId: "platform-org", creatorId: "u-creator" },
      },
      create: { brandId: "platform-org", creatorId: "u-creator" },
      update: {},
    });
    // (J10-1d) brandId is stamped by an in-tx compare-and-set: updateMany scoped
    // to brandId:null — NOT a plain update off the pre-tx snapshot.
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u-creator", brandId: null },
      data: { brandId: "platform-org" },
    });
  });

  it("(20) approve when the creator is already on a DIFFERENT org → membership upserted, brandId stamp is a no-overwrite CAS (WHERE brandId:null)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, brandId: "other-org" },
    });
    // In the real DB this CAS matches 0 rows (brandId is "other-org", not null).
    txMock.user.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    // The stamp is a CAS scoped to brandId:null — so it can NEVER overwrite the
    // creator's existing (different) org, regardless of the pre-tx snapshot.
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u-creator", brandId: null },
      data: { brandId: "platform-org" },
    });
    // The plan flip (a plain update) never carries a brandId.
    const brandIdWrites = txMock.user.update.mock.calls.filter((c) =>
      Object.prototype.hasOwnProperty.call(
        (c[0] as { data: Record<string, unknown> }).data,
        "brandId",
      ),
    );
    expect(brandIdWrites).toHaveLength(0);
    // The plan flip still ran exactly once.
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
    });
  });

  it("(21) approve with NO platform org anywhere → the platform org is lazily CREATED (non-loginable), then the creator attached via CAS", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, brandId: null },
    });
    // No flagged org and no "Ripple" org → getOrCreatePlatformOrg reaches CREATE.
    txMock.user.findFirst.mockResolvedValue(null);
    txMock.user.create.mockResolvedValue({ id: "platform-new", isPlatformOrg: true });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.user.create).toHaveBeenCalledTimes(1);
    const orgArg = txMock.user.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(orgArg.data.isPlatformOrg).toBe(true);
    expect(orgArg.data.role).toBe("BRAND");
    expect(orgArg.data.orgType).toBe("BRAND");
    // Non-loginable: a REAL random bcrypt cost-12 hash.
    expect(orgArg.data.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    // Membership + brandId attach to the NEWLY created org.
    expect(txMock.brandMembership.upsert).toHaveBeenCalledWith({
      where: {
        brandId_creatorId: { brandId: "platform-new", creatorId: "u-creator" },
      },
      create: { brandId: "platform-new", creatorId: "u-creator" },
      update: {},
    });
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u-creator", brandId: null },
      data: { brandId: "platform-new" },
    });
  });

  it("reject does NOT attach the creator to the platform org (no membership, no plan flip, no brandId CAS)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, brandId: null },
    });
    const res = await PATCH(makeReq({ action: "reject" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.brandMembership.upsert).not.toHaveBeenCalled();
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(txMock.user.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH — (J10-1) lifecycle lock is scoped to the APPROVE branch", () => {
  it("approve acquires the creator-lifecycle lock exactly once, keyed on the CREATOR (not the application)", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(lifecycleLockMock).toHaveBeenCalledTimes(1);
    // Second arg is the creator id (application.userId), not the application id.
    expect(lifecycleLockMock.mock.calls[0][1]).toBe("u-creator");
  });

  it("reject acquires NO lifecycle lock (it writes no membership/brandId — the CAS claim already serializes it)", async () => {
    const res = await PATCH(makeReq({ action: "reject" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(lifecycleLockMock).not.toHaveBeenCalled();
  });

  it("waitlist acquires NO lifecycle lock", async () => {
    const res = await PATCH(makeReq({ action: "waitlist" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(lifecycleLockMock).not.toHaveBeenCalled();
  });

  it("(J11) a losing approve (already decided, count 0) STILL acquires the lock — it now lives BEFORE the CAS — yet runs no post-claim side effects", async () => {
    txMock.ultraApplication.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(409);
    // (J11) The advisory lock is taken BEFORE the CAS to preserve the {advisory →
    // row lock} order that removes the approve↔account-delete ABBA deadlock, so a
    // losing approve acquires it FIRST, then finds count 0. This
    // wait-then-lose is REQUIRED for deadlock-freedom — NOT wasted work.
    expect(lifecycleLockMock).toHaveBeenCalledTimes(1);
    expect(lifecycleLockMock.mock.calls[0][1]).toBe("u-creator");
    // But nothing PAST the CAS runs for the loser: no plan flip, no membership
    // upsert, no Stripe cancel, no email.
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(txMock.brandMembership.upsert).not.toHaveBeenCalled();
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("PATCH — (J10-1/J11) tx budget + P2028/P2034 conflict mapping", () => {
  it("pins the explicit tx budget (60s timeout, 10s maxWait) so approve can wait the lifecycle lock out", async () => {
    await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(transactionMock).toHaveBeenCalledTimes(1);
    const opts = transactionMock.mock.calls[0][1] as {
      timeout?: number;
      maxWait?: number;
    };
    expect(opts).toMatchObject({ timeout: 60_000, maxWait: 10_000 });
  });

  // (J11-F2) EXPLICIT-ACCEPT policy test for THIS budget site: waiter budget ==
  // holder budget (both 60s), so a near-maximal wait on the advisory lock is
  // INTENTIONALLY allowed to exhaust the budget and return a retryable 409 rather
  // than enlarging the budget to leave teardown headroom (a 60s request already
  // brushes platform request limits). P2028 IS the "waited the full budget and lost
  // the race" signal.
  it("P2028 (waited the full budget on the lifecycle lock) → retryable 409, never a 500; no post-commit side effects run", async () => {
    const { Prisma } = await import("@prisma/client");
    transactionMock.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError(
        "Transaction API error: Transaction already closed (timeout)",
        { code: "P2028", clientVersion: "6.3.1" },
      );
    });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/timed out/i);
    // The tx never committed → the Stripe cancel and the decision email must not run.
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("(J11-F1) P2034 deadlock/serialization abort from the approve tx → retryable 409 (NOT 500); ZERO post-commit side effects", async () => {
    const { Prisma } = await import("@prisma/client");
    transactionMock.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError(
        "Transaction failed due to a write conflict or a deadlock. Please retry your transaction.",
        { code: "P2034", clientVersion: "6.3.1" },
      );
    });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    // Before J11 this rethrew (P2028-only catch) → an uncaught 500. Now the
    // repo-wide classifier maps it to a retryable 409.
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/conflict|try again/i);
    // The tx aborted → committed NOTHING → post-commit Stripe cancel / decision
    // email / alerts / admin notifications must ALL be skipped.
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
  });

  it("(J11-F1) a raw 40P01 deadlock SQLSTATE (native, not rolled up to P2034) → retryable 409, ZERO post-commit side effects", async () => {
    transactionMock.mockImplementationOnce(async () => {
      const e = new Error("deadlock detected") as Error & { code: string };
      e.code = "40P01";
      throw e;
    });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/conflict|try again/i);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
  });

  it("a non-conflict tx error still propagates (not swallowed into a 409)", async () => {
    transactionMock.mockImplementationOnce(async () => {
      throw new Error("unexpected boom");
    });
    await expect(
      PATCH(makeReq({ action: "approve" }), {
        params: Promise.resolve({ id: "app-1" }),
      }),
    ).rejects.toThrow("unexpected boom");
  });

  it("(5/J10-1d) a brandId set concurrently AFTER the pre-tx snapshot is NOT overwritten: the null-scoped CAS (count 0) is skipped, yet membership + approval + email still succeed", async () => {
    // Pre-tx snapshot says brandId null (the OLD code would blindly stamp), but the
    // in-tx CAS matches 0 rows — modelling a concurrent reassign/assign that set a
    // DIFFERENT brandId after the snapshot.
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, brandId: null },
    });
    txMock.user.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(200);
    // The stamp WAS attempted as a null-scoped CAS (so it can't clobber the
    // concurrently-set org)…
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u-creator", brandId: null },
      data: { brandId: "platform-org" },
    });
    // …and the rest of the approval is unaffected: plan flipped, membership
    // upserted, decision email sent.
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
    });
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});
