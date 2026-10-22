/**
 * POST /api/pricing/decision/lite — LITE IS OFF SALE.
 *
 * Owner, 2026-10-21: "Old plans exactly" — only Pro and Max are sold. This
 * route used to open a LITE Checkout for anyone without a live subscription,
 * and move a live subscriber onto LITE in place. Both doors are now closed:
 * every request gets the shared LITE_OFF_SALE 400 and Stripe is never called.
 *
 * Spec change: the previous cases here asserted a LITE checkout and an
 * in-place move to LITE. They were rewritten, not weakened — the owner's
 * decision removed the behaviour they pinned.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockGuardAdminImpersonation = vi.fn();
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

const mockCheckoutCreate = vi.fn();
const mockSubRetrieve = vi.fn();
const mockSubUpdate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    checkout: { sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) } },
    subscriptions: {
      retrieve: (...a: unknown[]) => mockSubRetrieve(...a),
      update: (...a: unknown[]) => mockSubUpdate(...a),
    },
  },
  PLANS: {
    LITE: { monthlyPriceId: "price_lite_month", yearlyPriceId: "price_lite_year" },
  },
  planForPriceId: () => null,
}));

import { POST } from "../lite/route";

describe("POST /api/pricing/decision/lite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockGuardAdminImpersonation.mockResolvedValue(null);
  });

  it("refuses with LITE_OFF_SALE and never calls Stripe", async () => {
    const res = await POST();

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("LITE_OFF_SALE");
    expect(body.error).toMatch(/Pro or Max/);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockSubUpdate).not.toHaveBeenCalled();
  });

  it("still requires a session first", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST();

    expect(res.status).toBe(401);
  });

  it("is blocked 403 while an admin is acting as this user", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "Not while acting as a user" }, { status: 403 }),
    );

    const res = await POST();

    expect(res.status).toBe(403);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });
});
