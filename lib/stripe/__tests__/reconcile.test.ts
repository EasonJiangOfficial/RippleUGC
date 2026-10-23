/**
 * Tests for `runStripeReconciliation` (post-mortem #11 — codex add-on).
 *
 * Covers:
 *   - Stripe sub status "canceled" + local plan "PRO" → divergence flagged.
 *   - Stripe sub status "active" + local plan "PRO" → no divergence.
 *   - User with `stripeSubscriptionId = "admin-override"` is skipped.
 *   - Stripe API throwing on retrieve → recorded as alert, doesn't fail the run.
 *   - Dunning / transient statuses (past_due, incomplete) → not flagged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
    },
  },
}));

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
  planForPriceId: (priceId: string) =>
    priceId.startsWith("price_max") ? "MAX" : "PRO",
  getStripe: () => ({
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubRetrieve(...args),
    },
  }),
}));

// ── Mock alerts ────────────────────────────────────────────────────────────
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

import {
  runStripeReconciliation,
  expectedPlanFromStatus,
} from "../reconcile";
import { ALERT_CODES } from "@/lib/alerts/registry";

describe("expectedPlanFromStatus", () => {
  it("maps active/trialing → PRO", () => {
    expect(expectedPlanFromStatus("active")).toBe("PRO");
    expect(expectedPlanFromStatus("trialing")).toBe("PRO");
  });

  it("maps canceled/incomplete_expired → FREE", () => {
    expect(expectedPlanFromStatus("canceled")).toBe("FREE");
    expect(expectedPlanFromStatus("incomplete_expired")).toBe("FREE");
  });

  it("maps dunning/transient statuses → null (no flip during dunning)", () => {
    expect(expectedPlanFromStatus("past_due")).toBeNull();
    expect(expectedPlanFromStatus("unpaid")).toBeNull();
    expect(expectedPlanFromStatus("incomplete")).toBeNull();
    expect(expectedPlanFromStatus("paused")).toBeNull();
  });
});

describe("runStripeReconciliation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("flags divergence when Stripe sub is canceled but local plan is PRO", async () => {
    mockUserFindMany.mockResolvedValue([
      {
        id: "user_1",
        plan: "PRO",
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_canceled",
      },
    ]);
    mockSubRetrieve.mockResolvedValue({ id: "sub_canceled", status: "canceled" });

    const report = await runStripeReconciliation();

    expect(report.scanned).toBe(1);
    expect(report.divergent).toBe(1);
    expect(report.diverged[0]).toEqual({
      userId: "user_1",
      reason: expect.stringContaining("Stripe status=canceled"),
    });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        severity: "ERROR",
        entityType: "User",
        entityId: "user_1",
      }),
    );
  });

  it("does NOT flag when Stripe sub is active and local plan is PRO", async () => {
    mockUserFindMany.mockResolvedValue([
      {
        id: "user_2",
        plan: "PRO",
        stripeCustomerId: "cus_2",
        stripeSubscriptionId: "sub_active",
      },
    ]);
    mockSubRetrieve.mockResolvedValue({ id: "sub_active", status: "active" });

    const report = await runStripeReconciliation();

    expect(report.scanned).toBe(1);
    expect(report.divergent).toBe(0);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("skips users with stripeSubscriptionId = 'admin-override'", async () => {
    // SQL-layer filter (startsWith "sub_") already excludes admin-override,
    // but the application-layer check is the defense-in-depth that this
    // test exercises directly.
    mockUserFindMany.mockResolvedValue([
      {
        id: "user_admin",
        plan: "PRO",
        stripeCustomerId: "cus_admin",
        // Simulate the DB returning the sentinel anyway (e.g. a future
        // change loosened the SQL filter).
        stripeSubscriptionId: "admin-override",
      },
    ]);

    const report = await runStripeReconciliation();

    expect(report.scanned).toBe(0);
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("skips an ADMIN paying a sold price (ADMIN never follows Stripe)", async () => {
    mockUserFindMany.mockResolvedValue([
      {
        id: "user_admin_paying",
        plan: "ADMIN",
        stripeCustomerId: "cus_ap",
        stripeSubscriptionId: "sub_admin_pro",
      },
    ]);
    mockSubRetrieve.mockResolvedValue({
      id: "sub_admin_pro",
      status: "active",
      items: { data: [{ price: { id: "price_pro_228" } }] },
    });

    const report = await runStripeReconciliation();

    expect(report.divergent).toBe(0);
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("logs an alert + continues when stripe.subscriptions.retrieve throws", async () => {
    mockUserFindMany.mockResolvedValue([
      {
        id: "user_3",
        plan: "PRO",
        stripeCustomerId: "cus_3",
        stripeSubscriptionId: "sub_broken",
      },
      {
        id: "user_4",
        plan: "PRO",
        stripeCustomerId: "cus_4",
        stripeSubscriptionId: "sub_ok",
      },
    ]);
    mockSubRetrieve.mockRejectedValueOnce(new Error("Stripe 503"));
    mockSubRetrieve.mockResolvedValueOnce({ id: "sub_ok", status: "active" });

    const report = await runStripeReconciliation();

    // Both users counted as scanned (one failed fetch, one OK).
    expect(report.scanned).toBe(2);
    // No divergence — second user's status matches local plan.
    expect(report.divergent).toBe(0);
    // Alert filed for the fetch failure.
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_RECONCILIATION_FETCH_FAILED,
        severity: "WARN",
        entityType: "User",
        entityId: "user_3",
      }),
    );
  });

  it("does NOT flag divergence during dunning (past_due) — webhook intentionally holds plan", async () => {
    mockUserFindMany.mockResolvedValue([
      {
        id: "user_dunning",
        plan: "PRO",
        stripeCustomerId: "cus_d",
        stripeSubscriptionId: "sub_past_due",
      },
    ]);
    mockSubRetrieve.mockResolvedValue({
      id: "sub_past_due",
      status: "past_due",
    });

    const report = await runStripeReconciliation();

    expect(report.scanned).toBe(1);
    expect(report.divergent).toBe(0);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});
