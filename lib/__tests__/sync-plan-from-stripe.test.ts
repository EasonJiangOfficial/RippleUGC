/**
 * Tests for syncPlanFromStripe (lib/plan.ts) — BLOCKER 6 fixes.
 *
 * Covers:
 *   - Optimistic lock: every write is gated on the subscription id observed
 *     at read time. A concurrent webhook that changed stripeSubscriptionId
 *     makes the guarded updateMany match 0 rows → no clobber, no cascade.
 *   - Return shape: { success: true } on the happy path, { success: false,
 *     error } when Stripe throws (errors are no longer silently swallowed).
 *   - Unmapped price id files a STRIPE_UNMAPPED_PRICE_ID alert and skips
 *     the write.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockConnectedAccountUpdateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    connectedAccount: {
      updateMany: (...args: unknown[]) => mockConnectedAccountUpdateMany(...args),
    },
  },
}));

const mockSubscriptionsList = vi.fn();
const mockPlanForPriceId = vi.fn();
vi.mock("@/lib/stripe", () => ({
  planForPriceId: (...args: unknown[]) => mockPlanForPriceId(...args),
  stripe: { subscriptions: { list: (...args: unknown[]) => mockSubscriptionsList(...args) } },
}));

const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

// restoreCampaignsOnUpgrade is dynamically imported inside syncPlanFromStripe.
// Mock it so we can assert WHEN re-upgrade auto-restore is (and isn't) invoked.
const mockRestoreCampaignsOnUpgrade = vi.fn();
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: (...args: unknown[]) =>
    mockRestoreCampaignsOnUpgrade(...args),
}));

import { syncPlanFromStripe } from "@/lib/plan";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { needsTrialDecision } from "@/lib/trial-gate";
import { effectivePlan } from "@/lib/plan-entitlement";

/** Build a Stripe subscription-list response with a single sub. */
function subList(id: string, priceId: string | null, cancelAt: number | null = null) {
  return {
    data: [
      {
        id,
        cancel_at: cancelAt,
        items: { data: [{ price: { id: priceId } }] },
      },
    ],
  };
}

const EMPTY = { data: [] };

describe("syncPlanFromStripe — optimistic lock (no-clobber)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("gates the active-sub write on the subscription id observed at read time", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_new", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The WHERE clause must pin the expected subscription id (sub_old) AND the
    // observed plan (so a concurrent same-customer sync can't clobber).
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "u1", stripeSubscriptionId: "sub_old", stripeCustomerId: "cus_1", plan: "PRO" },
      data: expect.objectContaining({ plan: "PRO", stripeSubscriptionId: "sub_new" }),
    });
  });

  it("does NOT clobber when a concurrent webhook changed the subscription id (count 0)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_new", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    // Concurrent webhook already moved the row off sub_old → 0 rows match.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const result = await syncPlanFromStripe("u1");

    // We report success (no error) but performed no further writes / no retry.
    expect(result).toEqual({ success: true });
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("skips the downgrade cascade when the guarded downgrade matches 0 rows", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    // No active, no trialing, no past_due → would downgrade to FREE.
    mockSubscriptionsList
      .mockResolvedValueOnce(EMPTY) // active
      .mockResolvedValueOnce(EMPTY) // trialing
      .mockResolvedValueOnce(EMPTY); // past_due
    // A concurrent webhook re-subscribed the user → downgrade matches 0 rows.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // No connectedAccount write runs when the downgrade lost the CAS.
    expect(mockConnectedAccountUpdateMany).not.toHaveBeenCalled();
  });

  // TOMBSTONE + INVERSION (2026-08-08): "runs the autoWarmup cascade only when
  // the downgrade actually applied" asserted the WINNING branch wrote
  // `connectedAccount.updateMany({ where: { userId }, data: { autoWarmup:
  // false } })` — a downgrade to FREE had to disable auto-warmup on every
  // account, and the guarded `count === 1` was what stopped it from firing on a
  // lost race. `ConnectedAccount.autoWarmup` was dropped with the in-app warmup
  // product. Inverted: the winning branch must now write NOTHING to
  // connectedAccount, which is the only way this file can still fail if the
  // cascade is reintroduced.
  it("runs NO connectedAccount cascade even when the downgrade applies (the autoWarmup cascade is gone)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList
      .mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY);
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The downgrade itself still lands…
    expect(mockUserUpdateMany).toHaveBeenCalled();
    // …with no connectedAccount side effect.
    expect(mockConnectedAccountUpdateMany).not.toHaveBeenCalled();
  });
});

describe("syncPlanFromStripe — customer-linked MAX without a subscription marker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX", stripeCustomerId: "cus_1", stripeSubscriptionId: null,
      trialEndsAt: new Date("2026-09-01T00:00:00Z"),
    });
  });

  it("proves nonpayment after checking active, trialing, grace, and all statuses", async () => {
    mockSubscriptionsList.mockResolvedValueOnce(EMPTY).mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY).mockResolvedValueOnce({ data: [], has_more: false });
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({
      success: true, verifiedUnpaidCustomerId: "cus_1",
    });
    expect(mockSubscriptionsList).toHaveBeenCalledTimes(4);
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("heals a missed paid webhook and provides no downgrade proof", async () => {
    mockSubscriptionsList.mockResolvedValueOnce(subList("sub_paid", "price_max"));
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    mockRestoreCampaignsOnUpgrade.mockResolvedValue(undefined);
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({ success: true });
    expect(mockUserUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "u1", stripeSubscriptionId: null, stripeCustomerId: "cus_1", plan: "MAX" },
      data: expect.objectContaining({ stripeSubscriptionId: "sub_paid" }),
    }));
  });

  it("atomically completes an expired accepted rollout when a paid subscription is verified", async () => {
    const acceptedAt = new Date("2026-09-01T00:00:00Z");
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE", stripeCustomerId: "cus_1", stripeSubscriptionId: null,
      creatorTrialAcceptedAt: acceptedAt, creatorTrialCompletedAt: null,
    });
    mockSubscriptionsList.mockResolvedValueOnce(subList("sub_paid", "price_max"));
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    mockRestoreCampaignsOnUpgrade.mockResolvedValue(undefined);
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({ success: true });
    expect(mockUserUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "u1", plan: "FREE", stripeSubscriptionId: null, stripeCustomerId: "cus_1",
        creatorTrialAcceptedAt: acceptedAt, creatorTrialCompletedAt: null,
      }),
      data: expect.objectContaining({
        plan: "MAX", stripeSubscriptionId: "sub_paid",
        creatorTrialCompletedAt: expect.any(Date),
      }),
    }));
    const completedAt = mockUserUpdateMany.mock.calls[0][0].data.creatorTrialCompletedAt as Date;
    const healed = {
      plan: "MAX" as const, stripeSubscriptionId: "sub_paid", trialEndsAt: new Date("2026-09-08T00:00:00Z"),
      trialDecisionMade: false, creatorTrialAcceptedAt: acceptedAt, creatorTrialCompletedAt: completedAt,
    };
    expect(needsTrialDecision(healed)).toBe(false);
    expect(effectivePlan(healed)).toBe("MAX");
  });

  it("does not attach an old customer's paid subscription after checkout swaps customer IDs", async () => {
    mockSubscriptionsList.mockResolvedValueOnce(subList("sub_old_customer", "price_max"));
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserUpdateMany.mockImplementation(async (args) => ({
      count: args.where.stripeCustomerId === "cus_new" ? 1 : 0,
    }));
    mockRestoreCampaignsOnUpgrade.mockResolvedValue(undefined);
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({ success: true });
    expect(mockUserUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stripeCustomerId: "cus_1", stripeSubscriptionId: null, plan: "MAX" }),
      data: expect.objectContaining({ stripeSubscriptionId: "sub_old_customer" }),
    }));
    await expect(mockUserUpdateMany.mock.results[0].value).resolves.toEqual({ count: 0 });
  });

  it("pins the customer ID in the trialing subscription heal", async () => {
    mockSubscriptionsList.mockResolvedValueOnce(EMPTY).mockResolvedValueOnce(subList("sub_trial", "price_max"));
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({ success: true });
    expect(mockUserUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stripeCustomerId: "cus_1", stripeSubscriptionId: null }),
      data: expect.objectContaining({ stripeSubscriptionId: "sub_trial" }),
    }));
  });

  it("withholds downgrade proof on an ambiguous or paginated subscription list", async () => {
    mockSubscriptionsList.mockResolvedValueOnce(EMPTY).mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY).mockResolvedValueOnce({
        data: [{ status: "incomplete" }], has_more: false,
      });
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({ success: true });
    mockSubscriptionsList.mockReset();
    mockSubscriptionsList.mockResolvedValueOnce(EMPTY).mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY).mockResolvedValueOnce({ data: [], has_more: true });
    await expect(syncPlanFromStripe("u1")).resolves.toEqual({ success: true });
  });

  it("withholds downgrade proof when Stripe fails", async () => {
    mockSubscriptionsList.mockRejectedValueOnce(new Error("Stripe unavailable"));
    await expect(syncPlanFromStripe("u1")).resolves.toMatchObject({ success: false });
  });
});

describe("syncPlanFromStripe — return shape", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns { success: false, error } when Stripe throws", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockRejectedValue(new Error("stripe down"));

    const result = await syncPlanFromStripe("u1");

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("stripe down");
  });

  it("returns { success: true } and skips writes for an admin-override user", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "admin-override",
      trialEndsAt: null,
    });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    expect(mockSubscriptionsList).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

});

describe("syncPlanFromStripe — FREE user heal (dropped checkout webhook)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("heals a FREE user with a customer + active sub to PRO, guarded on IS NULL", async () => {
    // Paid, but the checkout webhook was dropped: plan still FREE, no sub id,
    // but a stripeCustomerId exists and Stripe has an active subscription.
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_real", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The guard pins the observed (null) subscription id → compiles to IS NULL,
    // so a concurrent webhook that already set a sub id can't be clobbered. It
    // ALSO pins plan=FREE so a second concurrent heal (which also reads FREE)
    // can't both write — the first flips off FREE and the second's guard misses.
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "u1", stripeSubscriptionId: null, stripeCustomerId: "cus_1", plan: "FREE" },
      data: expect.objectContaining({ plan: "PRO", stripeSubscriptionId: "sub_real" }),
    });
  });

  it("short-circuits a FREE user with NO customer (never touched Stripe)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // No Stripe call, no write — the common free-user path stays cheap.
    expect(mockSubscriptionsList).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("leaves a FREE user with a customer but no active sub on FREE (no write)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(EMPTY); // no active sub

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // FREE is not PRO/MAX, so the trialing/grace/downgrade branch is skipped —
    // exactly one Stripe lookup, no write.
    expect(mockSubscriptionsList).toHaveBeenCalledTimes(1);
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });
});

describe("syncPlanFromStripe — heal-path plan guard (concurrent heal)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("pins the observed plan in the heal write so a second concurrent heal can't double-write", async () => {
    // Two /api/user/plan syncs run for the same FREE-with-customerId user. The
    // sub-id guard alone is `IS NULL` for both. The plan guard (plan=FREE) makes
    // the write single-winner: the first flips off FREE (count=1) and the second
    // matches 0 rows (the row is no longer FREE).
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_real", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    // Simulate the LOSER: the row is no longer FREE (a concurrent heal won).
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The WHERE pins both the null sub id AND the observed plan.
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "u1", stripeSubscriptionId: null, stripeCustomerId: "cus_1", plan: "FREE" },
      data: expect.objectContaining({ plan: "PRO", stripeSubscriptionId: "sub_real" }),
    });
  });
});

describe("syncPlanFromStripe — auto-warmup not auto-restored on re-activation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("does NOT re-enable autoWarmup when a FREE user heals back to PRO", async () => {
    // A prior downgrade set autoWarmup=false. Re-activation (heal to PRO) must
    // leave it off — auto-warmup is opt-in and the user re-enables per account.
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_real", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The connectedAccount table is only touched to DISABLE on downgrade —
    // re-activation never writes autoWarmup at all.
    expect(mockConnectedAccountUpdateMany).not.toHaveBeenCalled();
  });
});

describe("syncPlanFromStripe — re-upgrade auto-restore (decoupled from plan-write count)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    // restoreCampaignsOnUpgrade is idempotent / headroom-serialized; default it
    // to a benign no-op result so the await inside the sync resolves.
    mockRestoreCampaignsOnUpgrade.mockResolvedValue({
      restoredCount: 0,
      restoredIds: [],
    });
  });

  it("runs restore on an active-sub upgrade write that actually applied (count 1)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_real", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    expect(mockRestoreCampaignsOnUpgrade).toHaveBeenCalledTimes(1);
    expect(mockRestoreCampaignsOnUpgrade).toHaveBeenCalledWith("u1");
  });

  it("STILL runs restore when the plan row was already committed (webhook won, count 0)", async () => {
    // The webhook already wrote plan=PRO before this sync. The guarded
    // updateMany matches 0 rows — but the user's effective plan IS the upgrade
    // tier and any downgrade-archived campaigns must still be restored. The fix
    // decouples restore from count, so it runs even on the count===0 path.
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_real", "price_max"));
    mockPlanForPriceId.mockReturnValue("MAX");
    // The plan row no longer matches the observed (sub_old, PRO) guard.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The whole point of the fix: restore is NOT skipped just because this
    // particular sync wrote no plan row.
    expect(mockRestoreCampaignsOnUpgrade).toHaveBeenCalledTimes(1);
    expect(mockRestoreCampaignsOnUpgrade).toHaveBeenCalledWith("u1");
  });

  it("delegates over-restore prevention to restoreCampaignsOnUpgrade (calls it exactly once)", async () => {
    // syncPlanFromStripe must not pre-filter or loop — it calls restore exactly
    // once and trusts restoreCampaignsOnUpgrade's headroom-serialized,
    // advisory-locked logic to never over-restore past the new cap.
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_new", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    await syncPlanFromStripe("u1");

    expect(mockRestoreCampaignsOnUpgrade).toHaveBeenCalledTimes(1);
  });

  it("does NOT run restore on a downgrade-to-FREE sync (no active sub)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    // No active / trialing / past_due → downgrade to FREE branch.
    mockSubscriptionsList
      .mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY)
      .mockResolvedValueOnce(EMPTY);
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    mockConnectedAccountUpdateMany.mockResolvedValue({ count: 0 });

    await syncPlanFromStripe("u1");

    // A downgrade must never trigger auto-restore.
    expect(mockRestoreCampaignsOnUpgrade).not.toHaveBeenCalled();
  });

  it("never fails the sync when restore throws (best-effort, non-fatal)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_real", "price_pro"));
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    mockRestoreCampaignsOnUpgrade.mockRejectedValue(new Error("lock contention"));

    const result = await syncPlanFromStripe("u1");

    // The upgrade itself succeeded — a restore hiccup must not fail the sync.
    expect(result).toEqual({ success: true });
    expect(mockRestoreCampaignsOnUpgrade).toHaveBeenCalledTimes(1);
  });
});

describe("syncPlanFromStripe — unmapped price id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("files a STRIPE_UNMAPPED_PRICE_ID alert and skips the write", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_old",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(subList("sub_new", "price_unknown"));
    mockPlanForPriceId.mockReturnValue(null);

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        source: ALERT_SOURCES.INTERNAL_PLAN_SYNC,
        code: ALERT_CODES.STRIPE_UNMAPPED_PRICE_ID,
        severity: "ERROR",
      }),
    );
  });
});
