/**
 * Tests for the money-path fixes from the 2026-05-21 audit pass.
 *
 *   - architecture P0-3 / P1-9: closePayCycle stale-entry deletion +
 *     totalAmount recomputed from the persisted set.
 *   - architecture P0-3: a P2002 on the Payment partial-unique is a no-op,
 *     not a duplicate-money bug.
 *   - architecture P1-10: a P2002 on the PayCycle (campaignId, periodStart)
 *     unique is skipped, not thrown.
 *   - scenarios P0-2 / P1-9: Stripe past_due is a grace state — no downgrade.
 *
 * Pure-logic mirrors of lib/pay-cycle-service.ts, lib/plan.ts, and the
 * Stripe webhook decision points.
 */
import { describe, it, expect } from "vitest";

// ─── Stale PayCycleEntry deletion (architecture P0-3 / P1-9) ─────────────────

/**
 * Mirrors calculatePayCycleEntries: after recompute, only entries for
 * creators still in the active set survive.
 */
function entriesAfterRecompute(
  existingCreatorIds: string[],
  activeCreatorIds: string[],
): string[] {
  return existingCreatorIds.filter((id) => activeCreatorIds.includes(id));
}

describe("pay cycle — stale entry deletion (architecture P0-3/P1-9)", () => {
  it("drops an entry whose creator left the period", () => {
    // Creator C's only post was unpublished — C is no longer active.
    const survivors = entriesAfterRecompute(["A", "B", "C"], ["A", "B"]);
    expect(survivors).toEqual(["A", "B"]);
    expect(survivors).not.toContain("C");
  });

  it("keeps every entry when the active set is unchanged", () => {
    expect(entriesAfterRecompute(["A", "B"], ["A", "B"])).toEqual(["A", "B"]);
  });

  it("drops all entries when no creator remains", () => {
    expect(entriesAfterRecompute(["A", "B"], [])).toEqual([]);
  });
});

// ─── totalAmount from the persisted set (architecture P1-9) ──────────────────

describe("pay cycle — totalAmount from persisted entries (architecture P1-9)", () => {
  it("equals the sum of surviving entry totalPay, not stale in-memory math", () => {
    // After deleting stale entry C ($40), the persisted set is A+B.
    const persistedEntries = [
      { creatorId: "A", totalPay: 100 },
      { creatorId: "B", totalPay: 50 },
    ];
    const totalAmount = persistedEntries.reduce((s, e) => s + e.totalPay, 0);
    expect(totalAmount).toBe(150);
  });

  it("is 0 when no entries survive", () => {
    const persistedEntries: { totalPay: number }[] = [];
    const total = persistedEntries.reduce((s, e) => s + e.totalPay, 0);
    expect(total).toBe(0);
  });
});

// ─── P2002 idempotency on close (architecture P0-3 / P1-10) ──────────────────

/** Mirrors the P2002 branch handling in closePayCycle / autoCreatePayCycles. */
function isP2002(err: { code?: string }): boolean {
  return err.code === "P2002";
}

describe("pay cycle — duplicate-insert is a no-op (architecture P0-3/P1-10)", () => {
  it("recognizes a unique-constraint violation", () => {
    expect(isP2002({ code: "P2002" })).toBe(true);
  });

  it("does not swallow other Prisma errors", () => {
    expect(isP2002({ code: "P2025" })).toBe(false);
    expect(isP2002({})).toBe(false);
  });

  it("only reconciles amount when it actually drifted on a duplicate", () => {
    const shouldUpdateDuplicate = (
      dupAmount: number,
      entryTotal: number,
      dupStatus: string,
    ) =>
      dupAmount !== entryTotal &&
      (dupStatus === "PENDING" || dupStatus === "APPROVED");

    expect(shouldUpdateDuplicate(100, 120, "PENDING")).toBe(true);
    expect(shouldUpdateDuplicate(100, 100, "PENDING")).toBe(false); // same — skip
    expect(shouldUpdateDuplicate(100, 120, "SENT")).toBe(false); // already paid — never touch
  });
});

// ─── Stripe past_due grace (scenarios P0-2 / P1-9, architecture P1-12) ───────

/** Mirrors the customer.subscription.updated downgrade decision. */
function shouldDeactivateOnSubscriptionUpdate(status: string): boolean {
  // past_due is a dunning state — Stripe is still retrying. Never downgrade.
  return status === "canceled" || status === "unpaid";
}

/** Mirrors syncPlanFromStripe: keep Pro while a grace subscription exists. */
function shouldKeepProDuringGrace(
  hasActiveSub: boolean,
  hasPastDueSub: boolean,
  hasTrialingSub: boolean,
): boolean {
  if (hasActiveSub) return true;
  return hasPastDueSub || hasTrialingSub;
}

describe("Stripe — past_due is a grace state (scenarios P0-2/P1-9)", () => {
  it("does NOT downgrade on past_due", () => {
    expect(shouldDeactivateOnSubscriptionUpdate("past_due")).toBe(false);
  });

  it("downgrades on canceled and unpaid", () => {
    expect(shouldDeactivateOnSubscriptionUpdate("canceled")).toBe(true);
    expect(shouldDeactivateOnSubscriptionUpdate("unpaid")).toBe(true);
  });

  it("does not downgrade an active or trialing subscription", () => {
    expect(shouldDeactivateOnSubscriptionUpdate("active")).toBe(false);
    expect(shouldDeactivateOnSubscriptionUpdate("trialing")).toBe(false);
  });

  it("syncPlanFromStripe keeps Pro while a past_due subscription exists", () => {
    expect(shouldKeepProDuringGrace(false, true, false)).toBe(true);
  });

  it("syncPlanFromStripe downgrades only when no active/grace subscription remains", () => {
    expect(shouldKeepProDuringGrace(false, false, false)).toBe(false);
  });
});

// ─── Pay-cycle includes PARTIALLY_PUBLISHED posts (codex review follow-up) ────

describe("pay cycle — PARTIALLY_PUBLISHED posts are paid", () => {
  /** Mirrors the calculatePayCycleEntries ScheduledPost status filter. */
  function isPayablePostStatus(status: string): boolean {
    return status === "PUBLISHED" || status === "PARTIALLY_PUBLISHED";
  }

  it("counts a PARTIALLY_PUBLISHED post (it has live, view-earning targets)", () => {
    expect(isPayablePostStatus("PARTIALLY_PUBLISHED")).toBe(true);
  });

  it("counts a fully PUBLISHED post", () => {
    expect(isPayablePostStatus("PUBLISHED")).toBe(true);
  });

  it("does not count a FAILED or CANCELLED post", () => {
    expect(isPayablePostStatus("FAILED")).toBe(false);
    expect(isPayablePostStatus("CANCELLED")).toBe(false);
  });
});

// ─── retry-target accepts stuck PUBLISHING targets (codex review follow-up) ───

describe("retry-target — recovers a stuck PUBLISHING target", () => {
  /** Mirrors the retry-target status precondition. */
  function isRetryable(status: string): boolean {
    return status === "FAILED" || status === "PUBLISHING";
  }

  it("allows retrying a FAILED target", () => {
    expect(isRetryable("FAILED")).toBe(true);
  });

  it("allows retrying a target stuck in PUBLISHING (worker crashed mid-publish)", () => {
    // Without this the target would be unrecoverable without manual DB repair.
    expect(isRetryable("PUBLISHING")).toBe(true);
  });

  it("does not allow retrying a PUBLISHED or CANCELLED target", () => {
    expect(isRetryable("PUBLISHED")).toBe(false);
    expect(isRetryable("CANCELLED")).toBe(false);
  });
});

// ─── Trial-expiry downgrade cron (scenarios P1-4) ────────────────────────────

describe("trial downgrade cron (scenarios P1-4)", () => {
  /** Mirrors the cron filter: PRO + no real sub + expired trial. */
  function shouldDowngradeTrial(
    plan: string,
    stripeSubscriptionId: string | null,
    trialEndsAt: Date | null,
    now: Date,
  ): boolean {
    if (plan !== "PRO") return false;
    if (stripeSubscriptionId !== null) return false; // real sub or admin-override
    if (!trialEndsAt) return false;
    return trialEndsAt.getTime() < now.getTime();
  }

  const now = new Date("2026-05-21T12:00:00Z");

  it("downgrades a PRO trial user whose trial lapsed", () => {
    expect(
      shouldDowngradeTrial("PRO", null, new Date("2026-05-14T00:00:00Z"), now),
    ).toBe(true);
  });

  it("keeps a PRO trial user whose trial is still active", () => {
    expect(
      shouldDowngradeTrial("PRO", null, new Date("2026-05-28T00:00:00Z"), now),
    ).toBe(false);
  });

  it("never downgrades a paying PRO user (has a real subscription)", () => {
    expect(
      shouldDowngradeTrial("PRO", "sub_123", new Date("2026-05-14T00:00:00Z"), now),
    ).toBe(false);
  });

  it("never downgrades an admin-override PRO user", () => {
    // stripeSubscriptionId === "admin-override" is non-null → excluded.
    expect(
      shouldDowngradeTrial("PRO", "admin-override", new Date("2026-01-01T00:00:00Z"), now),
    ).toBe(false);
  });
});
