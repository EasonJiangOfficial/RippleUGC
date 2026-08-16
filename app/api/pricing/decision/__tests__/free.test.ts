/**
 * Tests for POST /api/pricing/decision/free — the "Downgrade to Free" action
 * of the trial-end pricing decision.
 *
 * Verifies: a user due a decision is downgraded to FREE + trialDecisionMade,
 * auto warmup is disabled, the call is idempotent, a user with no pending
 * decision is rejected, and an unauthenticated caller gets 401.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ── Mock session ───────────────────────────────────────────────────────────
const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
const mockConnectedAccountUpdateMany = vi.fn();

// The route now wraps the plan write + the managed drive-folder backfill in one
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
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...args: unknown[]) => mockCancelStripeSubscription(...args),
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { POST } from "../free/route";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

const EXPIRED = new Date(Date.now() - 24 * 60 * 60 * 1000);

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
    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was gated purely by a past
  // `trialEndsAt` (`needsTrialDecision`'s old date trigger); the owner ruling
  // deleted the clock, so a lapsed date alone no longer owes a decision. The
  // fact this test protects — a FINISHED trial gets downgraded here — still
  // holds; the fixture now finishes the trial the way it actually ends: all
  // 5 videos posted.
  it("downgrades an expired-trial user to FREE and marks the decision", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      trialDecisionMade: false,
      trialPostsPublished: TRIAL_FREE_POSTS,
    });

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: {
        plan: "FREE",
        trialDecisionMade: true,
        stripeSubscriptionId: null,
        stripePriceId: null,
        // The RECORDED BILLED AMOUNT is cleared with the price id — a retained
        // amount would keep pricing a user who no longer has a subscription.
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
      },
    });
    // TOMBSTONE + INVERSION (2026-08-08): this asserted the downgrade ALSO ran
    // `connectedAccount.updateMany({ data: { autoWarmup: false } })` — auto
    // warmup was Pro-only, so a self-downgrade to FREE had to turn it off on
    // every account. `ConnectedAccount.autoWarmup` was dropped with the in-app
    // warmup product, so the assertion is flipped: NO connectedAccount write.
    expect(mockConnectedAccountUpdateMany).not.toHaveBeenCalled();
    // THE LEGITIMATE PATH STILL WORKS, and it never reaches Stripe — a user who
    // owes a decision has no real subscription by construction, so the route has
    // nothing to cancel and no longer holds the ability to.
    expect(mockCancelStripeSubscription).not.toHaveBeenCalled();
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was gated purely by a past
  // `trialEndsAt`; the owner ruling deleted the clock, so a lapsed date alone
  // no longer owes a decision. The fact this test protects — an ordinary MAX
  // creator whose trial FINISHED still self-downgrades to FREE — still holds;
  // the fixture now finishes the trial the way it actually ends: all 5
  // videos posted.
  it("downgrades an expired-trial MAX user to FREE and marks the decision", async () => {
    // Non-regression: an ordinary MAX creator (trial finished, no real sub) must
    // still self-downgrade to FREE exactly as before — the managed-creator
    // exemption must not accidentally block an ordinary MAX creator. This is the
    // spec-Q17 anchor: a plan-keyed refusal would trap all 140 MAX rows here.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      trialDecisionMade: false,
      trialPostsPublished: TRIAL_FREE_POSTS,
    });

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: {
        plan: "FREE",
        trialDecisionMade: true,
        stripeSubscriptionId: null,
        stripePriceId: null,
        // The RECORDED BILLED AMOUNT is cleared with the price id — a retained
        // amount would keep pricing a user who no longer has a subscription.
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
      },
    });
  });

  it("is idempotent — a user who already decided still gets 200", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeSubscriptionId: null,
      trialEndsAt: EXPIRED,
      trialDecisionMade: true,
    });

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalled();
  });

  /**
   * ═══ BLOCKER 2 — THIS ROUTE CANCELLED A PAYING CUSTOMER'S SUBSCRIPTION ════
   *
   * The only guard was `if (!user.trialDecisionMade && !needsTrialDecision(user))`.
   * A user who CONVERTED to a paid plan has `trialDecisionMade = true`, so
   * `!user.trialDecisionMade` was false, the whole condition was false, and they
   * fell straight through the guard: `cancelStripeSubscription(sub_…)`, then
   * `plan: "FREE"` with every billing field nulled — and `needsFreePlanUpgrade`
   * then walled them at /pricing/decide. The route's OWN docblock says it "must
   * not strip Pro from a paying user".
   *
   * ⚠️ THIS `it()` REPLACES ONE THAT ASSERTED THE BUG. The old
   * "cancels a real Stripe subscription before clearing local billing fields"
   * used exactly this fixture (`sub_paid` + `trialDecisionMade: true`) and
   * asserted 200 + a Stripe cancel — it pinned the defect as the contract. The
   * cancel branch it covered is GONE from the route, because a real
   * subscription is now refused before any mutation, which makes cancelling
   * from here unreachable by construction rather than by argument.
   */
  it("BLOCKER 2 REGRESSION: a CONVERTED paying subscriber is REFUSED (409) and their Stripe subscription is never touched", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: "sub_live_customer",
      trialEndsAt: EXPIRED,
      trialDecisionMade: true,
    });

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

    expect(res.status).toBe(409);
    // NEVER call Stripe: a cancellation is irreversible and this is a live customer.
    expect(mockCancelStripeSubscription).not.toHaveBeenCalled();
    // And nothing local is written either — no plan flip, no billing-field wipe.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("BLOCKER 2 REGRESSION: a paying MAX subscriber mid-term is refused too, decided or not", async () => {
    // Same hole, second shape: an ACTIVE trial window plus a real subscription.
    // `needsTrialDecision` already returns false for any truthy subscription id,
    // so a real subscriber is never owed a trial decision by any route.
    for (const trialDecisionMade of [true, false]) {
      vi.clearAllMocks();
      mockUserFindUnique.mockResolvedValue({
        plan: "MAX",
        stripeSubscriptionId: "sub_live_customer",
        trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        trialDecisionMade,
      });

      const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

      expect(res.status).toBe(409);
      expect(mockCancelStripeSubscription).not.toHaveBeenCalled();
      expect(mockUserUpdate).not.toHaveBeenCalled();
    }
  });

  it("does not call Stripe for sentinel or missing subscription IDs", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeSubscriptionId: "admin-override",
      trialEndsAt: EXPIRED,
      trialDecisionMade: true,
    });

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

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

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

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

    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

    expect(res.status).toBe(409);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("returns 404 when the user row is missing", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));
    expect(res.status).toBe(404);
  });

  describe("a MANAGED creator is downgradeable only by an admin (owner directive 2026-07-10)", () => {
    // ⚠️ Spec Q17 re-keyed this refusal from `plan === "ULTRA"` to roster
    // MEMBERSHIP. The directive's substance is unchanged and so are the
    // assertions: what made self-downgrade unacceptable was that the creator's
    // content is in production with staff, which is a roster fact. Keying it on
    // PRO/MAX instead would forbid all 140 paying creators from ever
    // downgrading themselves.
    it("REGRESSION: a MANAGED creator with a made decision is refused (409) and NOTHING is mutated", async () => {
      // Before the fix this returned 200 and wrote plan=FREE on the creator
      // (trialDecisionMade=true skips the idempotent 409 gate, and the
      // admin-override sentinel is not a real sub so the Stripe-cancel branch
      // was also skipped).
      mockUserFindUnique.mockResolvedValue({
        plan: "MAX",
        stripeSubscriptionId: "admin-override",
        trialEndsAt: EXPIRED,
        trialDecisionMade: true,
        managedByVa: { id: "va-assignment-1" },
      });
      folderStore.rows = [
        {
          id: "f-legacy",
          userId: "u1",
          isActive: true,
          folderId: "raw-inbox",
          rawFolderId: null,
          readyFolderId: null,
        },
      ];

      const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

      expect(res.status).toBe(409);
      // Zero writes: no plan write, no Stripe cancel, no warmup disable, no
      // drive-folder backfill (the plan never flipped, so #751's remediation
      // must not run either).
      expect(mockUserUpdate).not.toHaveBeenCalled();
      expect(mockCancelStripeSubscription).not.toHaveBeenCalled();
      expect(mockConnectedAccountUpdateMany).not.toHaveBeenCalled();
      expect(folderStore.rows[0].rawFolderId).toBeNull();
      // Non-leaking, managed-plan-aware message routing the creator to their operator.
      const body = (await res.json()) as { error?: string };
      expect(body.error).toMatch(/manage|operator/i);
    });

    it("a MANAGED creator who genuinely owes a trial decision is STILL refused (409, no write)", async () => {
      // Edge case: trialDecisionMade=false + an expired trial + no real sub
      // genuinely satisfies needsTrialDecision(). A managed creator's content is
      // in production with staff, so even this path must refuse rather than
      // self-downgrade — the refusal is checked BEFORE the trial gate.
      mockUserFindUnique.mockResolvedValue({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: EXPIRED,
        trialDecisionMade: false,
        managedByVa: { id: "va-assignment-1" },
      });

      const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

      expect(res.status).toBe(409);
      expect(mockUserUpdate).not.toHaveBeenCalled();
      expect(mockCancelStripeSubscription).not.toHaveBeenCalled();
    });

    // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was gated purely by a past
    // `trialEndsAt`; the owner ruling deleted the clock, so a lapsed date
    // alone no longer owes a decision. The fact this test protects — an
    // unrostered creator whose trial FINISHED still self-downgrades and the
    // folder backfill still doesn't run for them — still holds; the fixture
    // now finishes the trial the way it actually ends: all 5 videos posted.
    it("an UNROSTERED (PRO) downgrade still succeeds and does NOT touch the folder", async () => {
      // Non-regression: an unrostered creator self-downgrades to FREE (200) and,
      // because they were never managed, the drive-folder backfill does not run.
      mockUserFindUnique.mockResolvedValue({
        plan: "PRO",
        stripeSubscriptionId: null,
        trialEndsAt: EXPIRED,
        trialDecisionMade: false,
        trialPostsPublished: TRIAL_FREE_POSTS,
      });
      folderStore.rows = [
        {
          id: "f-solo",
          userId: "u1",
          isActive: true,
          folderId: "solo",
          rawFolderId: null,
          readyFolderId: null,
        },
      ];

      const res = await POST(new NextRequest("http://localhost/api/pricing/decision/free", { method: "POST" }));

      expect(res.status).toBe(200);
      expect(mockUserUpdate).toHaveBeenCalled();
      expect(folderStore.rows[0].rawFolderId).toBeNull();
    });
  });
});
