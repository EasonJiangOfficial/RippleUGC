/**
 * Tests for DELETE /api/admin/brands — admin-only brand deletion.
 *
 * Regression guard for two bugs at once:
 *   1. "Delete brand button does nothing": a brand owns Payment.brandId /
 *      PayCycle.brandId rows whose FKs were ON DELETE RESTRICT, so a naive
 *      prisma.user.delete() raised a Postgres FK violation → 500.
 *   2. The old workaround hard-DELETED the brand's Payment rows, which wiped the
 *      payout history of every creator that brand had ever paid (a Payment row
 *      carries BOTH brandId and creatorId).
 *
 * The route now delegates to deleteUserPreservingFinancials (lib/user-delete),
 * which snapshots + DETACHES payments (never deletes them) and hard-deletes only
 * the brand's own pay cycles. It refuses (409) while money is in flight — the
 * guard runs BEFORE Stripe is cancelled so a refusal has no side effects.
 *
 * Coverage:
 *   - happy path → 200 { ok: true }, helper called, payments never hard-deleted
 *   - in-flight (guard) → 409, Stripe NOT cancelled, helper NOT called
 *   - in-flight (surfaced by the helper) → 409
 *   - concurrent double-delete (UserNotFoundError) → 404
 *   - unknown brand → 404, nothing touched
 *   - a non-BRAND user id (a creator) → 404, nothing touched
 *   - missing id → 400
 *   - non-admin caller → 403 (delegates to requireAdmin), nothing touched
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Stripe cancellation mock ────────────────────────────────────────────────
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
}));

// ─── Prisma mock — only the existence/role check is prisma now ───────────────
const findUniqueMock = vi.hoisted(() => vi.fn());
const userDeleteMock = vi.hoisted(() => vi.fn()); // must NEVER be called (helper owns deletion)
const paymentDeleteManyMock = vi.hoisted(() => vi.fn()); // must NEVER be called (payments preserved)
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      create: vi.fn(),
      delete: (...args: unknown[]) => userDeleteMock(...args),
    },
    payment: { deleteMany: (...args: unknown[]) => paymentDeleteManyMock(...args) },
  },
}));

// ─── bcrypt mock (module-level import in the route) ──────────────────────────
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn(async () => "hashed-pw") },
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
const assertUserDeletableMock = vi.hoisted(() => vi.fn());
const deleteUserMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/user-delete", () => ({
  assertUserDeletable: (...a: unknown[]) => assertUserDeletableMock(...a),
  deleteUserPreservingFinancials: (...a: unknown[]) => deleteUserMock(...a),
  InFlightPayoutError,
  UserNotFoundError,
}));

// Import AFTER mocks so the route picks them up.
import { DELETE } from "@/app/api/admin/brands/route";

const BRAND_ID = "brand-1";

function makeDeleteReq(id?: string): NextRequest {
  const url = id
    ? `http://localhost/api/admin/brands?id=${id}`
    : "http://localhost/api/admin/brands";
  return new NextRequest(url, { method: "DELETE" });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue({ id: BRAND_ID, role: "BRAND", brandName: "Acme" });
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  assertUserDeletableMock.mockResolvedValue(undefined);
  deleteUserMock.mockResolvedValue({
    paymentsDetachedAsBrand: 0,
    paymentsDetachedAsCreator: 0,
    payCyclesDeleted: 0,
  });
});

describe("DELETE /api/admin/brands — happy path", () => {
  it("deletes a brand via the payment-preserving helper and returns { ok: true }", async () => {
    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // Guard runs BEFORE Stripe cancel; then the helper runs.
    expect(assertUserDeletableMock).toHaveBeenCalledWith(BRAND_ID);
    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith(BRAND_ID);
    expect(deleteUserMock).toHaveBeenCalledWith(BRAND_ID);

    const guardAt = assertUserDeletableMock.mock.invocationCallOrder[0];
    const stripeAt = cancelStripeSubscriptionMock.mock.invocationCallOrder[0];
    const helperAt = deleteUserMock.mock.invocationCallOrder[0];
    expect(guardAt).toBeLessThan(stripeAt);
    expect(stripeAt).toBeLessThan(helperAt);

    // MONEY-SAFETY REGRESSION: payments are NEVER hard-deleted, and the route
    // never issues a raw user.delete().
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/admin/brands — in-flight payout guard (money-safety)", () => {
  it("refuses (409) when the guard reports in-flight money — Stripe NOT cancelled, helper NOT called", async () => {
    assertUserDeletableMock.mockRejectedValue(new InFlightPayoutError("in flight"));

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(409);
    expect(String((await res.json()).error)).toMatch(/in-flight/i);

    // Refusal has NO side effects.
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
  });

  it("refuses (409) when the helper itself surfaces InFlightPayoutError", async () => {
    deleteUserMock.mockRejectedValue(new InFlightPayoutError("in flight"));

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(409);
    expect(String((await res.json()).error)).toMatch(/in-flight/i);
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/admin/brands — idempotency", () => {
  it("returns 404 when a concurrent delete already removed the brand (UserNotFoundError)", async () => {
    deleteUserMock.mockRejectedValue(new UserNotFoundError("gone"));

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(404);
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/admin/brands — guards", () => {
  it("returns 404 for an unknown brand and touches nothing", async () => {
    findUniqueMock.mockResolvedValueOnce(null);
    const res = await DELETE(makeDeleteReq("does-not-exist"), undefined);
    expect(res.status).toBe(404);

    expect(assertUserDeletableMock).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the id belongs to a non-brand user (a creator) and touches nothing", async () => {
    findUniqueMock.mockResolvedValueOnce({ id: "creator-9", role: "CREATOR" });
    const res = await DELETE(makeDeleteReq("creator-9"), undefined);
    expect(res.status).toBe(404);

    expect(assertUserDeletableMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it("returns 400 when no id is provided and touches nothing", async () => {
    const res = await DELETE(makeDeleteReq(), undefined);
    expect(res.status).toBe(400);

    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-admin caller (delegates to requireAdmin) and touches nothing", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(403);

    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
  });
});
