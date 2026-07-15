/**
 * Tests for DELETE /api/user/delete — self-service account deletion.
 *
 * Deleting your account must PRESERVE its Payment (financial-audit) rows, so the
 * route delegates to deleteUserPreservingFinancials (lib/user-delete) instead of
 * a raw prisma.user.delete(). The in-flight-money guard runs BEFORE the Stripe
 * cancellation so a refusal has no side effects, and a concurrent double-submit
 * is idempotent (200, never 500).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ─── Session + impersonation-guard mocks ─────────────────────────────────────
const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...a: unknown[]) => requireSessionMock(...a),
}));

const guardMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: (...a: unknown[]) => guardMock(...a),
}));

// ─── Stripe cancellation mock ────────────────────────────────────────────────
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...a: unknown[]) => cancelStripeSubscriptionMock(...a),
}));

// ─── user-delete helper mock (hoisted stand-in error classes) ────────────────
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
const helpers = vi.hoisted(() => ({
  assertUserDeletable: vi.fn(),
  deleteUserPreservingFinancials: vi.fn(),
}));
vi.mock("@/lib/user-delete", () => ({
  assertUserDeletable: (...a: unknown[]) => helpers.assertUserDeletable(...a),
  deleteUserPreservingFinancials: (...a: unknown[]) =>
    helpers.deleteUserPreservingFinancials(...a),
  InFlightPayoutError,
  UserNotFoundError,
}));

import { DELETE } from "@/app/api/user/delete/route";

function delReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/user/delete", {
    method: "DELETE",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  guardMock.mockResolvedValue(null);
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  helpers.assertUserDeletable.mockResolvedValue(undefined);
  helpers.deleteUserPreservingFinancials.mockResolvedValue({
    paymentsDetachedAsBrand: 0,
    paymentsDetachedAsCreator: 0,
    payCyclesDeleted: 0,
  });
});

describe("DELETE /api/user/delete", () => {
  it("deletes the account via the payment-preserving helper → 200 { success: true }", async () => {
    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    // Guard → Stripe cancel → helper, in that order.
    expect(helpers.assertUserDeletable).toHaveBeenCalledWith("u1");
    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith("u1");
    expect(helpers.deleteUserPreservingFinancials).toHaveBeenCalledWith("u1");
    const guardAt = helpers.assertUserDeletable.mock.invocationCallOrder[0];
    const stripeAt = cancelStripeSubscriptionMock.mock.invocationCallOrder[0];
    const helperAt = helpers.deleteUserPreservingFinancials.mock.invocationCallOrder[0];
    expect(guardAt).toBeLessThan(stripeAt);
    expect(stripeAt).toBeLessThan(helperAt);
  });

  it("returns the session error when unauthenticated, deleting nothing", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(401);
    expect(helpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
  });

  it("returns the impersonation-guard response (act-as blocked), deleting nothing", async () => {
    guardMock.mockResolvedValue(
      NextResponse.json({ error: "Blocked while acting as this user" }, { status: 403 }),
    );

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(403);
    expect(helpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON with 400, deleting nothing", async () => {
    const res = await DELETE(delReq("not json{"));
    expect(res.status).toBe(400);
    expect(helpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("requires the exact confirm literal (400 otherwise), deleting nothing", async () => {
    const res = await DELETE(delReq({ confirm: "delete" }));
    expect(res.status).toBe(400);
    expect(helpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
  });

  it("refuses (409) when money is in flight — Stripe NOT cancelled, helper NOT called", async () => {
    helpers.assertUserDeletable.mockRejectedValue(new InFlightPayoutError("in flight"));

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(409);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(helpers.deleteUserPreservingFinancials).not.toHaveBeenCalled();
  });

  it("refuses (409) when the helper surfaces InFlightPayoutError", async () => {
    helpers.deleteUserPreservingFinancials.mockRejectedValue(
      new InFlightPayoutError("in flight"),
    );

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(409);
  });

  it("is idempotent: a concurrent double-submit (UserNotFoundError) → 200 { success: true }", async () => {
    helpers.deleteUserPreservingFinancials.mockRejectedValue(new UserNotFoundError("gone"));

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });
});
