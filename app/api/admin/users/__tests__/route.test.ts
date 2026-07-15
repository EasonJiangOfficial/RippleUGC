/**
 * Tests for POST /api/admin/users { userId, action: "restore-trial" } — the
 * admin escape hatch that undoes a false-positive anti-trial-recycle drop.
 *
 * These exercise the route END-TO-END against the REAL
 * restoreTrialAndClearFingerprints (only prisma/stripe/plan are mocked), so the
 * plan-clobber guard is proven through the HTTP layer, not just in isolation:
 *   - non-admin → 403, nothing touched
 *   - malformed body → 400, nothing touched
 *   - unknown user → 404, no plan/fingerprint write
 *   - ULTRA user → 200 with trialRestored:false and NO plan write (the #756
 *     "ULTRA is admin-only-downgrade" invariant, reached via the route)
 *   - FREE user (the recycle-drop shape) → 200 with trialRestored:true and the
 *     MAX-trial plan write actually applied
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ─── Auth mock ────────────────────────────────────────────────────────────────
const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

// ─── Prisma mock — shared by the route's existence check AND the real
//     trial-restore lib the route calls through to ────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    socialAccountFingerprint: { upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── Stripe (TRIAL_DURATION_MS, pulled in by trial-restore) ─────────────────────
vi.mock("@/lib/stripe", () => ({ TRIAL_DURATION_MS: 7 * 24 * 60 * 60 * 1000 }));

// ─── lib/plan (cancelStripeSubscription — imported at route top, DELETE-only) ───
const planMock = vi.hoisted(() => ({ cancelStripeSubscription: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...a: unknown[]) =>
    planMock.cancelStripeSubscription(...a),
}));

// ─── user-delete helper mock (DELETE handler) — hoisted stand-in error classes
//     so the route's `instanceof` checks resolve against the SAME constructors ─
const { InFlightPayoutError, UserNotFoundError } = vi.hoisted(() => ({
  InFlightPayoutError: class extends Error {
    constructor(message = "in flight") {
      super(message);
      this.name = "InFlightPayoutError";
    }
  },
  UserNotFoundError: class extends Error {
    constructor(message = "not found") {
      super(message);
      this.name = "UserNotFoundError";
    }
  },
}));
const userDeleteHelpers = vi.hoisted(() => ({
  assertUserDeletable: vi.fn(),
  deleteUserPreservingFinancials: vi.fn(),
}));
vi.mock("@/lib/user-delete", () => ({
  assertUserDeletable: (...a: unknown[]) => userDeleteHelpers.assertUserDeletable(...a),
  deleteUserPreservingFinancials: (...a: unknown[]) =>
    userDeleteHelpers.deleteUserPreservingFinancials(...a),
  InFlightPayoutError,
  UserNotFoundError,
}));

import { POST, DELETE } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: "admin-1",
    error: null,
  });

const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// A findUnique row of the given plan with two re-pointable connected accounts.
function userRow(plan: string) {
  return {
    id: "u1",
    plan,
    trialEndsAt: null,
    trialDecisionMade: true,
    connectedAccounts: [
      { platform: "TIKTOK", platformUserId: "tt1" },
      { platform: "INSTAGRAM", platformUserId: "ig1" },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.update.mockResolvedValue({});
  prismaMock.socialAccountFingerprint.upsert.mockResolvedValue({});
});

describe("POST /api/admin/users restore-trial — auth", () => {
  it("non-admin → 403, nothing looked up or written", async () => {
    asNonAdmin();
    const res = await POST(postReq({ userId: "u1", action: "restore-trial" }), {});
    expect(res.status).toBe(403);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.socialAccountFingerprint.upsert).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/users restore-trial — validation", () => {
  it("missing userId → 400, nothing looked up", async () => {
    asAdmin();
    const res = await POST(postReq({ action: "restore-trial" }), {});
    expect(res.status).toBe(400);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("wrong action literal → 400", async () => {
    asAdmin();
    const res = await POST(postReq({ userId: "u1", action: "delete" }), {});
    expect(res.status).toBe(400);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("unknown user → 404, no plan or fingerprint write", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await POST(postReq({ userId: "ghost", action: "restore-trial" }), {});
    expect(res.status).toBe(404);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.socialAccountFingerprint.upsert).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/users restore-trial — plan-clobber guard (through the route)", () => {
  it("ULTRA user → 200 { trialRestored:false }, NO plan write, fingerprints re-pointed", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue(userRow("ULTRA"));
    const res = await POST(postReq({ userId: "u1", action: "restore-trial" }), {});
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      fingerprintsRepointed: 2,
      trialRestored: false,
    });
    // The route must not have downgraded the ULTRA user to a MAX trial.
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.socialAccountFingerprint.upsert).toHaveBeenCalledTimes(2);
  });

  it("PRO subscriber → 200 { trialRestored:false }, NO plan write", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue(userRow("PRO"));
    const res = await POST(postReq({ userId: "u1", action: "restore-trial" }), {});
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      fingerprintsRepointed: 2,
      trialRestored: false,
    });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("FREE user (recycle-drop shape) → 200 { trialRestored:true }, MAX-trial write applied", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue(userRow("FREE"));
    const res = await POST(postReq({ userId: "u1", action: "restore-trial" }), {});
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      fingerprintsRepointed: 2,
      trialRestored: true,
    });
    expect(prismaMock.user.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "u1" },
        data: expect.objectContaining({
          plan: "MAX",
          trialDecisionMade: false,
        }),
      }),
    );
  });
});

// ─── DELETE /api/admin/users?id=xxx — delete a user, PRESERVING payments ───────
function delReq(id?: string): NextRequest {
  const url = id
    ? `http://localhost/api/admin/users?id=${id}`
    : "http://localhost/api/admin/users";
  return new NextRequest(url, { method: "DELETE" });
}

describe("DELETE /api/admin/users — payment-preserving deletion", () => {
  beforeEach(() => {
    prismaMock.user.delete.mockResolvedValue({ id: "u1" });
    planMock.cancelStripeSubscription.mockResolvedValue(undefined);
    userDeleteHelpers.assertUserDeletable.mockResolvedValue(undefined);
    userDeleteHelpers.deleteUserPreservingFinancials.mockResolvedValue({
      paymentsDetachedAsBrand: 0,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 0,
    });
  });

  it("deletes an existing user via the payment-preserving helper → 200 { ok: true }", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue({ id: "u1" });

    const res = await DELETE(delReq("u1"), {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // Guard runs BEFORE Stripe cancel; the helper owns the delete (never a raw
    // prisma.user.delete()).
    expect(userDeleteHelpers.assertUserDeletable).toHaveBeenCalledWith("u1");
    expect(planMock.cancelStripeSubscription).toHaveBeenCalledWith("u1");
    expect(userDeleteHelpers.deleteUserPreservingFinancials).toHaveBeenCalledWith("u1");
    const guardAt = userDeleteHelpers.assertUserDeletable.mock.invocationCallOrder[0];
    const stripeAt = planMock.cancelStripeSubscription.mock.invocationCallOrder[0];
    expect(guardAt).toBeLessThan(stripeAt);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it("non-admin → 403, nothing looked up or deleted", async () => {
    asNonAdmin();
    const res = await DELETE(delReq("u1"), {});
    expect(res.status).toBe(403);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(userDeleteHelpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("missing id → 400, nothing looked up or deleted", async () => {
    asAdmin();
    const res = await DELETE(delReq(), {});
    expect(res.status).toBe(400);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(userDeleteHelpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("unknown user → 404, no Stripe cancel, no delete", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await DELETE(delReq("ghost"), {});
    expect(res.status).toBe(404);
    expect(planMock.cancelStripeSubscription).not.toHaveBeenCalled();
    expect(userDeleteHelpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("in-flight money (guard throws) → 409, Stripe NOT cancelled, helper NOT called", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue({ id: "u1" });
    userDeleteHelpers.assertUserDeletable.mockRejectedValue(
      new InFlightPayoutError("in flight"),
    );

    const res = await DELETE(delReq("u1"), {});
    expect(res.status).toBe(409);
    expect(planMock.cancelStripeSubscription).not.toHaveBeenCalled();
    expect(userDeleteHelpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("concurrent double-delete (helper throws UserNotFoundError) → 404", async () => {
    asAdmin();
    prismaMock.user.findUnique.mockResolvedValue({ id: "u1" });
    userDeleteHelpers.deleteUserPreservingFinancials.mockRejectedValue(
      new UserNotFoundError("gone"),
    );

    const res = await DELETE(delReq("u1"), {});
    expect(res.status).toBe(404);
  });
});
