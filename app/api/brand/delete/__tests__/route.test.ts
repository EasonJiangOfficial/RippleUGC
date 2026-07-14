/**
 * Tests for DELETE /api/brand/delete — OWNER-ONLY brand deletion.
 *
 * Deleting the brand destroys the org but must PRESERVE its Payment (financial-
 * audit) rows, so the route delegates to deleteUserPreservingFinancials
 * (lib/user-delete) instead of a raw prisma.user.delete(). A team MANAGER must
 * 403 via requireBrandOwner. Auth runs through the REAL lib/brand-auth
 * (getServerSession + BrandTeamMember resolution mocked underneath); the
 * admin-impersonation guard is mocked to its pass-through (its blocking
 * behavior is pinned in lib/admin/__tests__/impersonation-guardrails.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), delete: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guard: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guard(),
  // Consumed by resolveEffectiveSession inside the real brand-auth path:
  // no act-as cookie → the original session is used untouched.
  readAdminImpersonationClaim: vi.fn(async () => null),
  validateAdminImpersonationClaimForSession: vi.fn(async () => null),
}));

// ─── Stripe cancellation mock ────────────────────────────────────────────────
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...a: unknown[]) => cancelStripeSubscriptionMock(...a),
}));

// ─── user-delete helper mock (hoisted stand-in error classes so the route's
//     `instanceof` checks resolve against the SAME constructors) ───────────────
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
const mockAssertDeletable = vi.hoisted(() => vi.fn());
const mockDeleteUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/user-delete", () => ({
  assertUserDeletable: (...a: unknown[]) => mockAssertDeletable(...a),
  deleteUserPreservingFinancials: (...a: unknown[]) => mockDeleteUser(...a),
  InFlightPayoutError,
  UserNotFoundError,
}));

import { DELETE } from "@/app/api/brand/delete/route";

function delReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/delete", {
    method: "DELETE",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue(null);
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mockAssertDeletable.mockResolvedValue(undefined);
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  mockDeleteUser.mockResolvedValue({
    paymentsDetachedAsBrand: 0,
    paymentsDetachedAsCreator: 0,
    payCyclesDeleted: 0,
  });
});

describe("DELETE /api/brand/delete", () => {
  it("the owner can delete the brand, delegating to the payment-preserving helper", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    // Preserves financials — never a raw user.delete().
    expect(mockDeleteUser).toHaveBeenCalledWith("brand-1");
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
    // Wires the same order as the other 3 delete routes: guard pre-check →
    // Stripe cancel → payment-preserving delete.
    expect(mockAssertDeletable).toHaveBeenCalledWith("brand-1");
    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith("brand-1");
    const guardAt = mockAssertDeletable.mock.invocationCallOrder[0];
    const stripeAt = cancelStripeSubscriptionMock.mock.invocationCallOrder[0];
    const helperAt = mockDeleteUser.mock.invocationCallOrder[0];
    expect(guardAt).toBeLessThan(stripeAt);
    expect(stripeAt).toBeLessThan(helperAt);
  });

  it("refuses (409) at the pre-check when money is in flight — Stripe NOT cancelled, nothing deleted", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mockAssertDeletable.mockRejectedValue(new InFlightPayoutError("in flight"));

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(409);
    expect(String((await res.json()).error)).toMatch(/in flight|in-flight/i);
    // A refusal must have NO side effects: no Stripe cancel, no delete.
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("returns 409 (nothing deleted) when the helper surfaces InFlightPayoutError", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mockDeleteUser.mockRejectedValue(new InFlightPayoutError("in flight"));

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(409);
    expect(String((await res.json()).error)).toMatch(/in flight|in-flight/i);
    expect(mockDeleteUser).toHaveBeenCalledWith("brand-1");
  });

  it("is idempotent: a concurrent double-delete (UserNotFoundError) → 200, not 500", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mockDeleteUser.mockRejectedValue(new UserNotFoundError("gone"));

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });

  it("a team MANAGER gets 403 (owner-only) and nothing is deleted", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "coach-1", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/owner access required/i);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(403);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("still requires the confirmation string (400 otherwise), nothing deleted", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await DELETE(delReq({ confirm: "nope" }));
    expect(res.status).toBe(400);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });
});
