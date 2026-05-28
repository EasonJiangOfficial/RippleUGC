/**
 * Tests for POST /api/pricing/decision/free — the "Downgrade to Free" action
 * of the trial-end pricing decision.
 *
 * Verifies: a user due a decision is downgraded to FREE + trialDecisionMade,
 * auto warmup is disabled, the call is idempotent, a user with no pending
 * decision is rejected, and an unauthenticated caller gets 401.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

// ── Mock session ───────────────────────────────────────────────────────────
const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
const mockConnectedAccountUpdateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
    connectedAccount: {
      updateMany: (...a: unknown[]) => mockConnectedAccountUpdateMany(...a),
    },
  },
}));

const mockCancelStripeSubscription = vi.fn();
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...args: unknown[]) => mockCancelStripeSubscription(...args),
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { POST } from "../free/route";

const EXPIRED = new Date(Date.now() - 24 * 60 * 60 * 1000);

describe("POST /api/pricing/decision/free", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockConnectedAccountUpdateMany.mockResolvedValue({ count: 0 });
    mockCancelStripeSubscription.mockResolvedValue(undefined);
  });

  it("rejects an unauthenticated caller with 401", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST();
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("downgrades an expired-trial user to FREE and marks the decision", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      trialDecisionMade: false,
    });

    const res = await POST();

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: {
        plan: "FREE",
        trialDecisionMade: true,
        stripeSubscriptionId: null,
        stripePriceId: null,
        planExpiresAt: null,
      },
    });
    // Auto warmup is Pro-only — disabled on downgrade.
    expect(mockConnectedAccountUpdateMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
      data: { autoWarmup: false },
    });
  });

  it("is idempotent — a user who already decided still gets 200", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      trialDecisionMade: true,
    });

    const res = await POST();

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalled();
  });

  it("cancels a real Stripe subscription before clearing local billing fields", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: "sub_paid",
      trialEndsAt: EXPIRED,
      trialDecisionMade: true,
    });

    const res = await POST();

    expect(res.status).toBe(200);
    expect(mockCancelStripeSubscription).toHaveBeenCalledWith("u1");
    expect(mockCancelStripeSubscription.mock.invocationCallOrder[0]).toBeLessThan(
      mockUserUpdate.mock.invocationCallOrder[0],
    );
  });

  it("does not call Stripe for sentinel or missing subscription IDs", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeSubscriptionId: "admin-override",
      trialEndsAt: EXPIRED,
      trialDecisionMade: true,
    });

    const res = await POST();

    expect(res.status).toBe(200);
    expect(mockCancelStripeSubscription).not.toHaveBeenCalled();
  });

  it("rejects a user with no pending decision (trial still active)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      trialDecisionMade: false,
    });

    const res = await POST();

    expect(res.status).toBe(409);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("does not downgrade a paying subscriber", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: "sub_paid",
      trialEndsAt: EXPIRED,
      trialDecisionMade: false,
    });

    const res = await POST();

    expect(res.status).toBe(409);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("returns 404 when the user row is missing", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(404);
  });
});
