/**
 * Pins that syncPlanFromStripe (lib/plan.ts) SKIPS the dual-account permanent-
 * MAX sentinel exactly like it skips 'admin-override' — the sentinel anchors a
 * grant with no real Stripe subscription behind it, so a sync must never fall
 * through to the active-sub lookup and downgrade the MAX plan back to FREE.
 *
 * The regression this guards: a dual-account MAX user who ALSO carries a
 * stripeCustomerId (from a past checkout) would, WITHOUT the skip, reach the
 * `stripe.subscriptions.list` branch and (finding no active sub) be reset to
 * FREE. The skip returns { success: true } before any Stripe call or write.
 *
 * Module mocks are file-local (hoisted) so they don't touch the pure
 * effectivePlan/limit tests in the sibling plan-dual-account-max.test.ts.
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
vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: {
    subscriptions: { list: (...args: unknown[]) => mockSubscriptionsList(...args) },
  },
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: vi.fn(),
}));

import { DUAL_ACCOUNT_SUBSCRIPTION_ID, syncPlanFromStripe } from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("syncPlanFromStripe — dual-account MAX sentinel skip (mirrors admin-override)", () => {
  it("returns { success: true } and does NO Stripe call / write, even WITH a stripeCustomerId", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      stripeCustomerId: "cus_pastCheckout",
      stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
      trialEndsAt: null,
    });

    const result = await syncPlanFromStripe("u1");

    expect(result).toEqual({ success: true });
    // The whole point: the sentinel short-circuits BEFORE the active-sub lookup,
    // so nothing can downgrade the granted MAX plan.
    expect(mockSubscriptionsList).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockConnectedAccountUpdateMany).not.toHaveBeenCalled();
  });
});
