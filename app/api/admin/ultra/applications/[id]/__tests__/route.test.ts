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
  it("approves: attaches the platform org, writes NO plan, and sends email", async () => {
    // ⚠️ Spec Q17. This used to assert `data: { plan: "ULTRA", trialDecisionMade
    // : true }`. Approval no longer changes the creator's tier at all — it makes
    // them attachable to platform VAs/editors, and the PRO/MAX subscription they
    // already hold is what pays for the managed service.
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    for (const call of txMock.user.update.mock.calls) {
      const data = (call[0] as { data: Record<string, unknown> }).data;
      expect(data).not.toHaveProperty("plan");
      expect(data).not.toHaveProperty("trialDecisionMade");
    }
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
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
  // the admin Waitlist button parks apps there. This PATCH is the ONLY route
  // that admits a creator to the managed programme — WAITLISTED must never be
  // terminal. (It used to be the only `plan: "ULTRA"` write path too; spec Q17
  // deleted the tier and that write with it.)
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
    // The winning claim attaches the org exactly like a PENDING approve — and
    // like a PENDING approve it writes no plan and cancels no subscription.
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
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

  it("double-approve race on a WAITLISTED app: loser (count 0) → 409, attach + email run EXACTLY once", async () => {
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
    // Exactly one org attach and one email across the win + the no-op.
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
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

  it("double-click approve: the org attach runs EXACTLY once and exactly one email across a win + a no-op", async () => {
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
    // Across BOTH calls: one org attach, one decision email, ZERO Stripe calls.
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH approve — the legacy Stripe subscription cancel is DELETED (spec Q17)", () => {
  // ⚠️ This block asserted the cancel's full contract: cancel AFTER the tx
  // commits, using POST-CLAIM billing pointers; a guarded cleanup WHERE pinning
  // the canceled sub id; an entity-scoped alert + admin notify on Stripe
  // failure. All of it was correct while approval MOVED the creator onto an
  // operator-granted tier that REPLACED what they were paying for.
  //
  // Q17 re-implemented those entitlements in PRO and MAX, so the subscription is
  // now what pays for the managed service. Cancelling it on approval would
  // cancel a paying customer and strip the entitlements approval grants. The
  // helper is deleted; the assertions are inverted so a restore turns this red.
  // The wiring-level version of this guard lives in
  // approve-never-cancels-subscription.adversarial.test.ts.
  it("approve calls NO cancel helper and writes NO billing cleanup", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(notifyAdminsMock).not.toHaveBeenCalled();
  });

  it("an applicant holding a REAL sub_ id keeps it — the fixture the cancel existed for", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: {
        ...baseApp.user,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_legacy",
      },
    });

    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });

    expect(res.status).toBe(200);
    expect(cancelLegacyMock).not.toHaveBeenCalled();
    // No write anywhere clears the subscription pointer.
    expect(userUpdateManyMock).not.toHaveBeenCalled();
    for (const call of txMock.user.update.mock.calls) {
      expect((call[0] as { data: Record<string, unknown> }).data).not.toHaveProperty(
        "stripeSubscriptionId",
      );
    }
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

describe("PATCH approve — Ripple platform-org attach (managed creators belong to Ripple)", () => {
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
    // No plain `user.update` may carry a brandId — the CAS above owns that
    // field, so a snapshot-derived overwrite can never sneak back in.
    const brandIdWrites = txMock.user.update.mock.calls.filter((c) =>
      Object.prototype.hasOwnProperty.call(
        (c[0] as { data: Record<string, unknown> }).data,
        "brandId",
      ),
    );
    expect(brandIdWrites).toHaveLength(0);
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

  it("reject does NOT attach the creator to the platform org (no membership, no brandId CAS)", async () => {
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
    // …and the rest of the approval is unaffected: membership upserted,
    // decision email sent, application claimed.
    expect(txMock.ultraApplication.updateMany).toHaveBeenCalledTimes(1);
    expect(txMock.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});
