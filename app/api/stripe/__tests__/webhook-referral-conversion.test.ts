/**
 * ═══ WHEN DOES A REFERRAL CONVERT? ═════════════════════════════════════════
 *
 * The owner asked (2026-09-03) to "make sure the referal system works with the
 * new plans and works in general". The question the code never wrote down is
 * WHEN a referred creator counts as converted, now that MAX ships with a 7-day
 * trial. Three answers were possible: at signup, at the first invoice, or at
 * the first invoice that actually took money.
 *
 * THE RULE, read off the existing code and pinned here:
 *
 *   A referral converts on the FIRST `invoice.paid` WHERE MONEY MOVED
 *   (`invoice.amount_paid > 0`) — never at signup, and never on a trial's
 *   $0 invoice.
 *
 * That is what `app/api/stripe/webhook/route.ts` already does, and it is the
 * right rule: a trial can be abandoned before a single charge, so paying the
 * referrer at signup or at the trial's $0 invoice pays for revenue that may
 * never arrive. `isFirstPaidInvoiceForUser` keeps the attribution at
 * SIGNED_UP through the whole trial, so the conversion simply lands later —
 * on the invoice that ends the trial. Nothing expires in between.
 *
 * The `/referrals` page copy is written to match ("A free trial does not pay a
 * reward on its own — the reward lands when the trial ends and the first
 * charge goes through"). If this rule ever changes, that copy changes with it.
 *
 * Also pinned: the price id the webhook hands to `recordConversion` is the
 * SUBSCRIPTION's price, which is what `resolveReferrerRewardCents` tiers on.
 * All three V2 tiers (LITE, PRO, MAX) must reach it — LITE is the one that was
 * missing everywhere else.
 *
 * Every Stripe call is a fake. Nothing in this file may reach the network.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (priceId: string) =>
    priceId.startsWith("price_max")
      ? "MAX"
      : priceId.startsWith("price_lite")
        ? "LITE"
        : priceId.startsWith("price_pro")
          ? "PRO"
          : null,
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: { retrieve: (...args: unknown[]) => mockSubRetrieve(...args) },
  },
}));

const mockUserFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({
      user: { update: vi.fn(async () => ({})) },
      creditAccount: { findUnique: async () => null },
    }),
    user: {
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      findFirst: vi.fn(),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    portfolio: { findUnique: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));

vi.mock("@/lib/stripe/event-policy", () => ({
  getStripeEventPolicy: () => "retry-on-failure",
  isStripeConnectEventType: () => false,
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ sendPaymentFailedEmail: vi.fn() }));

vi.mock("@/lib/stripe-billed-amount", () => ({
  subscriptionBilledAmount: () => ({ amountCents: 14900, interval: "month" }),
}));
vi.mock("@/lib/credits/activation", () => ({
  grantCreditsOnPlanActivation: vi.fn(async () => ({})),
}));

// ── The two referral seams under test ─────────────────────────────────────
const mockRecordConversion = vi.fn();
vi.mock("@/lib/referral/attribution", () => ({
  recordConversion: (...args: unknown[]) => mockRecordConversion(...args),
}));

const mockIsFirstPaidInvoice = vi.fn();
vi.mock("@/lib/referral/conversion", () => ({
  isFirstPaidInvoiceForUser: (...args: unknown[]) =>
    mockIsFirstPaidInvoice(...args),
}));

vi.mock("@/lib/referral/withdraw", () => ({
  handleReferralTransferWebhook: vi.fn(),
}));

import { POST } from "../webhook/route";

function makeReq(): NextRequest {
  const headers = new Headers();
  headers.set("stripe-signature", "sig");
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

/** An `invoice.paid` event for one customer, at a chosen paid amount. */
function invoicePaidEvent({
  eventId,
  amountPaid,
  priceId,
  status = "active",
}: {
  eventId: string;
  amountPaid: number;
  priceId: string;
  status?: string;
}) {
  mockSubRetrieve.mockResolvedValue({
    id: "sub_ref",
    customer: "cus_referred",
    status,
    cancel_at: null,
    metadata: {},
    items: { data: [{ price: { id: priceId, unit_amount: 14900 } }] },
  });
  return {
    id: eventId,
    type: "invoice.paid",
    data: {
      object: {
        id: "in_1",
        customer: "cus_referred",
        amount_paid: amountPaid,
        parent: { subscription_details: { subscription: "sub_ref" } },
      },
    },
  };
}

describe("Stripe webhook — referral conversion timing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    mockUserFindMany.mockResolvedValue([
      { id: "user_referred", v2LoyaltyClaimedAt: null },
    ]);
    mockIsFirstPaidInvoice.mockResolvedValue(true);
    mockRecordConversion.mockResolvedValue({ converted: true });
  });

  it("retries a transient referral conversion failure instead of acknowledging a lost reward", async () => {
    mockConstructEvent.mockReturnValue(invoicePaidEvent({
      eventId: "evt_referral_retry", amountPaid: 4900, priceId: "price_lite_month",
    }));
    mockRecordConversion.mockRejectedValueOnce(new Error("temporary conversion failure"));
    const failed = await POST(makeReq());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ retry: true });
    const retried = await POST(makeReq());
    expect(retried.status).toBe(200);
    expect(mockRecordConversion).toHaveBeenCalledTimes(2);
    expect(mockRecordConversion.mock.calls.map((args) => args[1])).toEqual([
      "evt_referral_retry", "evt_referral_retry",
    ]);
  });

  it("does NOT convert on a trial's $0 invoice", async () => {
    mockConstructEvent.mockReturnValue(
      invoicePaidEvent({
        eventId: "evt_trial",
        amountPaid: 0,
        priceId: "price_max_month",
        status: "trialing",
      }),
    );

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockRecordConversion).not.toHaveBeenCalled();
    // The eligibility read is not even reached — a $0 invoice is not a sale.
    expect(mockIsFirstPaidInvoice).not.toHaveBeenCalled();
  });

  it.each([
    ["LITE", "price_lite_month"],
    ["PRO", "price_pro_month"],
    ["MAX", "price_max_month"],
  ])(
    "converts on the first paid invoice for %s, passing that tier's price id",
    async (_tier, priceId) => {
      mockConstructEvent.mockReturnValue(
        invoicePaidEvent({
          eventId: `evt_paid_${priceId}`,
          amountPaid: 4900,
          priceId,
        }),
      );

      const res = await POST(makeReq());

      expect(res.status).toBe(200);
      expect(mockRecordConversion).toHaveBeenCalledTimes(1);
      const args = mockRecordConversion.mock.calls[0];
      expect(args[0]).toBe("user_referred");
      expect(args[1]).toBe(`evt_paid_${priceId}`); // idempotency key = event id
      expect(args[2]).toBe("sub_ref");
      expect(args[3]).toBe("cus_referred");
      // The reward tier is resolved from THIS price id — see
      // lib/referral/reward-amount.ts.
      expect(args[5]).toBe(priceId);
    },
  );

  it("skips conversion when the attribution is not eligible", async () => {
    mockIsFirstPaidInvoice.mockResolvedValue(false);
    mockConstructEvent.mockReturnValue(
      invoicePaidEvent({
        eventId: "evt_not_eligible",
        amountPaid: 4900,
        priceId: "price_pro_month",
      }),
    );

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockIsFirstPaidInvoice).toHaveBeenCalledWith("user_referred");
    expect(mockRecordConversion).not.toHaveBeenCalled();
  });

  it("refuses to convert when more than one user shares the Stripe customer", async () => {
    mockUserFindMany.mockResolvedValue([
      { id: "user_a", v2LoyaltyClaimedAt: null },
      { id: "user_b", v2LoyaltyClaimedAt: null },
    ]);
    mockConstructEvent.mockReturnValue(
      invoicePaidEvent({
        eventId: "evt_ambiguous",
        amountPaid: 4900,
        priceId: "price_pro_month",
      }),
    );

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockRecordConversion).not.toHaveBeenCalled();
  });
});
