/**
 * Webhook replay pins for a residual ULTRA row — POST /api/stripe/webhook.
 *
 * ═══ WHAT SPEC Q17 CHANGED ════════════════════════════════════════════════
 * Written when an admin Ultra-approve CANCELLED the creator's legacy PRO/MAX
 * subscription: a delayed replay for that sub would then have written
 * `plan: "PRO"` over the operator-granted ULTRA tier, a real downgrade.
 * `activatePro` carried a `preserveUltra` branch that omitted the `plan` key.
 *
 * Q17 deleted the tier and the approve-time cancel together, so neither half of
 * that hazard remains — and `preserveUltra` is deleted with them. What survives,
 * and is still pinned here:
 *   1. an activation replay now WRITES the mapped plan; for a residual ULTRA row
 *      that means it lands on a real tier instead of an unrepresentable one;
 *   2. deactivatePro's plan pin is UNCHANGED — the guarded updateMany WHERE
 *      pins plan IN (LITE, PRO, MAX) — every SOLD tier — so a residual ULTRA row
 *      still matches 0 rows on
 *      a customer.subscription.deleted replay and is never downgraded by one;
 *   3. (syncPlanFromStripe's matching change is pinned in
 *      lib/__tests__/sync-plan-from-stripe.test.ts.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockPlanForPriceId = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (...args: unknown[]) => mockPlanForPriceId(...args),
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubRetrieve(...args),
    },
  },
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: vi.fn(),
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
  },
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));
const mockRestoreCampaigns = vi.fn();
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: (...args: unknown[]) =>
    mockRestoreCampaigns(...args),
}));

import { POST } from "../route";

function makeReq(body: string): NextRequest {
  const headers = new Headers();
  headers.set("stripe-signature", "sig");
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body,
  });
}

const ultraUser = {
  id: "u_ultra",
  plan: "ULTRA",
  stripeCustomerId: "cus_ultra",
  stripeSubscriptionId: null,
};

const legacySub = {
  id: "sub_legacy",
  status: "active",
  cancel_at: null,
  created: 1_700_000_000,
  customer: "cus_ultra",
  items: { data: [{ price: { id: "price_pro_monthly" } }] },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: false });
  mockStripeEventUpdate.mockResolvedValue({});
  mockPlanForPriceId.mockReturnValue("PRO");
  mockUserFindMany.mockResolvedValue([ultraUser]);
  mockUserUpdate.mockResolvedValue({});
  mockRestoreCampaigns.mockResolvedValue(undefined);
});

describe("POST /api/stripe/webhook — ULTRA replay never clobbers the plan", () => {
  it("invoice.paid replay for the approval-CANCELED legacy sub is inert — no write, plan stays ULTRA", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_ultra_inv",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_ultra",
          amount_paid: 0,
          parent: {
            subscription_details: { subscription: "sub_legacy" },
          },
        },
      },
    });
    // Realistic replay: the admin approve already canceled the legacy sub, so a
    // late invoice.paid redelivery retrieves it as `canceled`. The invoice.paid
    // live-status gate skips a non-active/trialing sub BEFORE any activation —
    // so no re-stamp, no downgrade, and the A1 double-billing neutralizer is
    // never reached (a canceled sub is inert). Plan stays ULTRA. (The LIVE-sub
    // double-billing case via invoice.paid is pinned in ultra-double-billing.)
    mockSubRetrieve.mockResolvedValue({ ...legacySub, status: "canceled" });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("checkout.session.completed REPLAY now WRITES the mapped plan (MAX — the fold target)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_ultra_checkout",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "subscription",
          customer: "cus_ultra",
          subscription: "sub_legacy",
        },
      },
    });
    // A redelivered completed-Checkout retrieves a cancelled sub — inert, so it
    // falls through to the ordinary re-stamp. Post-Q17 that re-stamp includes
    // `plan`, and the price here maps to MAX, which is precisely where the ULTRA
    // tombstone folds — so the write is lateral in effect as well as legal.
    mockSubRetrieve.mockResolvedValue({ ...legacySub, status: "canceled" });
    mockPlanForPriceId.mockReturnValue("MAX");

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const { data } = mockUserUpdate.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.plan).toBe("MAX");
  });

  it("customer.subscription.deleted replay matches 0 rows — the WHERE pins the SOLD tiers", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_ultra_del",
      type: "customer.subscription.deleted",
      data: {
        object: { id: "sub_legacy", customer: "cus_ultra", status: "canceled" },
      },
    });
    // The ULTRA user's row never matches the plan-pinned WHERE.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const { where } = mockUserUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(where).toMatchObject({
      id: "u_ultra",
      stripeSubscriptionId: "sub_legacy",
      plan: { in: ["LITE", "PRO", "MAX"] },
    });
    // count === 0 is logged and skipped — no downgrade write ever lands.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("customer.subscription.updated (status canceled) replay also downgrades nothing for ULTRA", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_ultra_upd",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_legacy",
          customer: "cus_ultra",
          status: "canceled",
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      },
    });
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    const { where } = mockUserUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(where).toMatchObject({ plan: { in: ["LITE", "PRO", "MAX"] } });
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
});
