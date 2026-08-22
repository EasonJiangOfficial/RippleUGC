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

// The route now wraps the plan write + the ULTRA drive-folder backfill in one
// interactive transaction. The folder store is where-HONORING so a backfill can
// be asserted for real; tx.user.update IS mockUserUpdate so existing assertions
// on the plan write are unchanged.
interface FreeTestFolder {
  id: string;
  userId: string;
  isActive: boolean;
  folderId: string;
  rawFolderId: string | null;
  readyFolderId: string | null;
}
const folderStore = vi.hoisted(() => ({ rows: [] as FreeTestFolder[] }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
    connectedAccount: {
      updateMany: (...a: unknown[]) => mockConnectedAccountUpdateMany(...a),
    },
    $transaction: async (
      cb: (tx: {
        user: { update: (a: unknown) => unknown };
        driveWatchFolder: {
          findMany: (args: {
            where: {
              userId: string;
              isActive: boolean;
              rawFolderId: null;
              readyFolderId: null;
            };
            select: { id: true; folderId: true };
          }) => Promise<Array<{ id: string; folderId: string }>>;
          update: (args: {
            where: { id: string };
            data: { rawFolderId: string };
          }) => Promise<unknown>;
        };
      }) => Promise<unknown>,
    ) =>
      cb({
        user: { update: (a: unknown) => mockUserUpdate(a) },
        driveWatchFolder: {
          async findMany(args) {
            const { userId, isActive, rawFolderId, readyFolderId } = args.where;
            return folderStore.rows
              .filter(
                (r) =>
                  r.userId === userId &&
                  r.isActive === isActive &&
                  r.rawFolderId === rawFolderId &&
                  r.readyFolderId === readyFolderId,
              )
              .map((r) => ({ id: r.id, folderId: r.folderId }));
          },
          async update(args) {
            const idx = folderStore.rows.findIndex(
              (r) => r.id === args.where.id,
            );
            folderStore.rows[idx] = {
              ...folderStore.rows[idx],
              rawFolderId: args.data.rawFolderId,
            };
            return folderStore.rows[idx];
          },
        },
      }),
  },
}));

const mockCancelStripeSubscription = vi.fn();
vi.mock("@/lib/plan", async (importOriginal) => ({
  // Partial mock: the route also reads EFFECTIVE_PLAN_SELECT (the select that
  // carries the trial post budget), so a total mock leaves it undefined and
  // every case 500s.
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  cancelStripeSubscription: (...args: unknown[]) => mockCancelStripeSubscription(...args),
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { POST } from "../free/route";

const EXPIRED = new Date(Date.now() - 24 * 60 * 60 * 1000);
/**
 * ⚠️ A PAST `trialEndsAt` NO LONGER ENDS A TRIAL (owner ruling, 2026-08-15):
 * it is only the MARKER that an account HAS one, and the trial ends after five
 * POSTED videos. Every fixture that means "this trial is over" therefore also
 * carries a spent budget — the rows EFFECTIVE_PLAN_SELECT returns.
 */
const SPENT = Array.from({ length: 5 }, (_, i) => ({
  createdAt: new Date(2026, 0, i + 1),
}));

describe("POST /api/pricing/decision/free", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockUserUpdate.mockResolvedValue({});
    mockConnectedAccountUpdateMany.mockResolvedValue({ count: 0 });
    mockCancelStripeSubscription.mockResolvedValue(undefined);
    folderStore.rows = [];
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
      scheduledPosts: SPENT,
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

  it("downgrades an expired-trial MAX user to FREE and marks the decision", async () => {
    // Non-regression: an ordinary MAX creator (trial lapsed, no real sub) must
    // still self-downgrade to FREE exactly as before — the ULTRA exemption must
    // not accidentally block MAX.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      scheduledPosts: SPENT,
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
  });

  it("is idempotent — a user who already decided still gets 200", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      scheduledPosts: SPENT,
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
      scheduledPosts: SPENT,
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
      scheduledPosts: SPENT,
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
      scheduledPosts: SPENT,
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
