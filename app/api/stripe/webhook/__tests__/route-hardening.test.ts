/**
 * Hardening tests for POST /api/stripe/webhook (pre-launch fixes).
 *
 * Covers four confirmed bugs in the Stripe webhook handler:
 *
 *  1. [HIGH] customer.subscription.deleted/updated downgraded by customer only.
 *     A still-active SECOND subscription must survive when an OLD sub cancels.
 *     deactivatePro now guards the downgrade on
 *     `stripeSubscriptionId = event.subscription.id`.
 *
 *  2. OWNER DECISION: a real cancellation/downgrade clears trialEndsAt (so a
 *     trial-granted MAX never lingers after the user drops to FREE).
 *
 *  3. [MEDIUM] customer.subscription.created had a policy but no handler — it
 *     now activates the plan for active/trialing subscriptions.
 *
 *  4. [MEDIUM] invoice.paid must NOT re-grant PRO/MAX for a canceled/unpaid
 *     subscription (a late-settling final invoice cannot resurrect a paid
 *     plan we already correctly downgraded).
 *
 *  5. [MEDIUM] checkout.session.async_payment_succeeded had no case — an async
 *     portfolio payment now reaches the portfolio handler. Since the $50 charge
 *     was removed (2026-08-20) that handler refunds the payment and grants the
 *     portfolio free; the point of the guard is that the event is HANDLED at
 *     all, not silently dropped leaving the creator charged.
 *
 * All side-effect modules are mocked — no real DB / Stripe / queue.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockCompleteTrial = vi.fn();
vi.mock("@/lib/billing/creator-trial-plan-choice", () => ({
  persistCreatorTrialPlanChoice: (...args: unknown[]) => mockCompleteTrial(...args),
}));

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
    refunds: {
      create: (...args: unknown[]) => mockRefundCreate(...args),
    },
  },
}));
const mockRefundCreate = vi.fn();

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockPortfolioFindUnique = vi.fn();
const mockPortfolioUpdate = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    portfolio: {
      findUnique: (...args: unknown[]) => mockPortfolioFindUnique(...args),
      update: (...args: unknown[]) => mockPortfolioUpdate(...args),
    },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
  },
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
const mockMarkPaid = vi.fn();
const mockMarkPortfolioPaidFree = vi.fn();
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: (...args: unknown[]) => mockMarkPaid(...args),
  markPortfolioPaidFree: (...args: unknown[]) => mockMarkPortfolioPaidFree(...args),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

import { POST } from "../route";

function makeReq(): NextRequest {
  const headers = new Headers();
  headers.set("stripe-signature", "sig");
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

describe("POST /api/stripe/webhook — hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: false });
    mockStripeEventUpdate.mockResolvedValue({});
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockRefundCreate.mockResolvedValue({ id: "re_1" });
    mockPortfolioUpdate.mockResolvedValue({});
    mockMarkPortfolioPaidFree.mockResolvedValue(undefined);
  });

  it.each([false, true])("completes only an explicit rollout checkout, marker=%s", async (explicitChoice) => {
    const subscription = {
      id: "sub_trial_choice", customer: "cus_1", status: "active", cancel_at: null,
      metadata: explicitChoice ? { creatorTrialChoice: "1" } : {},
      items: { data: [{ price: { id: "price_pro" } }] },
    };
    mockConstructEvent.mockReturnValue({ id: "evt_trial_choice", type: "customer.subscription.updated", data: { object: subscription } });
    mockSubRetrieve.mockResolvedValue(subscription);
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    if (explicitChoice) expect(mockCompleteTrial).toHaveBeenCalledWith("user_1", expect.objectContaining({ plan: "PRO" }), { not: "ADMIN" });
    else expect(mockCompleteTrial).not.toHaveBeenCalled();
  });

  // ── Bug 1: downgrade by the SPECIFIC subscription, not the customer ────────

  it("downgrades only when the deleted sub is the user's CURRENT subscription", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_del_match",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_A", customer: "cus_1", status: "canceled" } },
    });
    // updateMany matched 1 row — the deleted sub WAS the current one.
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);

    // The downgrade is gated on the event's subscription id AND that the user
    // is currently on a SOLD tier — LITE/PRO/MAX (a downgrade for an already-
    // FREE or comped-ADMIN user is a no-op).
    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "user_1",
          stripeSubscriptionId: "sub_A",
          plan: { in: ["LITE", "PRO", "MAX"] },
        },
        data: expect.objectContaining({ plan: "FREE" }),
      }),
    );
  });

  it("does NOT wipe the user to FREE when a stale OLD sub cancels but a second sub is live", async () => {
    // User's current sub is sub_B (still active); a stale sub_A now cancels.
    mockConstructEvent.mockReturnValue({
      id: "evt_del_stale",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_A", customer: "cus_1", status: "canceled" } },
    });
    // The guarded updateMany matches 0 rows because the user's
    // stripeSubscriptionId is sub_B, not the deleted sub_A.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);

    // It attempted the guarded write (which no-op'd) — and crucially the WHERE
    // pins the event's sub id, so a non-matching sub can never downgrade.
    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "user_1",
          stripeSubscriptionId: "sub_A",
          plan: { in: ["LITE", "PRO", "MAX"] },
        },
      }),
    );
    // No unguarded user.update wipe path exists anymore.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  // ── Bug 2: cancellation clears trialEndsAt ────────────────────────────────

  it("clears trialEndsAt on a real cancellation (drops to FREE immediately)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_del_trial",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_A", customer: "cus_1", status: "canceled" } },
    });
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    await POST(makeReq());

    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan: "FREE",
          stripeSubscriptionId: null,
          stripePriceId: null,
          planExpiresAt: null,
          trialEndsAt: null,
        }),
      }),
    );
  });

  it("subscription.updated → canceled also routes through the guarded downgrade", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_upd_canceled",
      type: "customer.subscription.updated",
      data: { object: { id: "sub_A", customer: "cus_1", status: "canceled" } },
    });
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "user_1",
          stripeSubscriptionId: "sub_A",
          plan: { in: ["LITE", "PRO", "MAX"] },
        },
        data: expect.objectContaining({ plan: "FREE", trialEndsAt: null }),
      }),
    );
  });

  // ── Bug 3: customer.subscription.created activates ────────────────────────

  it("activates the plan on customer.subscription.created (active)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_created",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_new",
          customer: "cus_1",
          status: "active",
          cancel_at: null,
          items: { data: [{ price: { id: "price_pro" } }] },
        },
      },
    });
    // S3: the created lane re-retrieves the LIVE sub and branches on its
    // CURRENT status (a stale created(active) can't resurrect a canceled sub).
    mockSubRetrieve.mockResolvedValue({
      id: "sub_new",
      customer: "cus_1",
      status: "active",
      cancel_at: null,
      items: { data: [{ price: { id: "price_pro" } }] },
    });
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserUpdate.mockResolvedValue({});

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan: "PRO",
          stripeSubscriptionId: "sub_new",
        }),
      }),
    );
  });

  it("does NOT activate on customer.subscription.created when status is incomplete", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_created_incomplete",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_new",
          customer: "cus_1",
          status: "incomplete",
          items: { data: [{ price: { id: "price_pro" } }] },
        },
      },
    });
    // S3: the LIVE sub is still incomplete → not active/trialing → no activation.
    mockSubRetrieve.mockResolvedValue({
      id: "sub_new",
      customer: "cus_1",
      status: "incomplete",
      items: { data: [{ price: { id: "price_pro" } }] },
    });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  // ── Bug 4: invoice.paid does not re-grant a canceled subscription ─────────

  it("ignores invoice.paid when the subscription is no longer active/trialing", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_invoice_canceled_sub",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_1",
          id: "in_1",
          parent: { subscription_details: { subscription: "sub_dead" } },
        },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_dead",
      status: "canceled",
      cancel_at: null,
      items: { data: [{ price: { id: "price_pro" } }] },
    });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    // No re-activation for a canceled subscription.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("still grants PRO on invoice.paid for an active subscription", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_invoice_active_sub",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_1",
          id: "in_2",
          parent: { subscription_details: { subscription: "sub_live" } },
        },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_live",
      status: "active",
      cancel_at: null,
      items: { data: [{ price: { id: "price_pro" } }] },
    });
    mockUserUpdate.mockResolvedValue({});

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: "PRO" }),
      }),
    );
  });

  // ── Bug 5: async portfolio payment flips to PAID ──────────────────────────

  it("handles a portfolio on checkout.session.async_payment_succeeded", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_async_pf",
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: {
          id: "cs_pf_1",
          mode: "payment",
          payment_status: "paid",
          payment_intent: "pi_1",
          metadata: { portfolioId: "pf_1", kind: "portfolio" },
        },
      },
    });
    mockPortfolioFindUnique.mockResolvedValue({
      id: "pf_1",
      stripeCheckoutSessionId: "cs_pf_1",
      email: "ava@example.com",
    });

    mockMarkPaid.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    // ⛳ THE PROPERTY IS THE ROUTING, AND IT IS UNCHANGED: an
    // `async_payment_succeeded` event REACHES the portfolio handler instead of
    // being dropped on the floor. That is what "Bug 5" was about.
    //
    // What changed is only what the handler then does. It used to refund and
    // grant free; since 2026-08-26 a late payment is RECONCILED with `markPaid`
    // — the refund branch ran unconditionally (`isPortfolioFreeForEmail` is true
    // for everyone now) and had made `markPaid` unreachable, so the webhook
    // could not record a real payment at all. See
    // `__tests__/api/portfolio-webhook-payment.test.ts` for the full ruling.
    expect(mockMarkPaid).toHaveBeenCalledWith(
      expect.objectContaining({ portfolioId: "pf_1" }),
    );
    expect(mockRefundCreate).not.toHaveBeenCalled();
    expect(mockMarkPortfolioPaidFree).not.toHaveBeenCalled();
  });

  // ── Task: subscription.deleted is a no-op for an already-FREE user ────────

  it("subscription.deleted for an already-FREE user is a guarded no-op (count 0, no error)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_del_already_free",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_A", customer: "cus_1", status: "canceled" } },
    });
    // The user is already FREE → the `plan IN (LITE,PRO,MAX)` guard matches 0 rows.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    // The downgrade WHERE pins the sub id AND plan IN (LITE,PRO,MAX) so a redundant
    // re-null of an already-FREE user never happens.
    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "user_1",
          stripeSubscriptionId: "sub_A",
          plan: { in: ["LITE", "PRO", "MAX"] },
        },
      }),
    );
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  // ── Task: transient portfolio-not-found retries (retry-on-failure) ────────

  it("retries (500) when a paid portfolio session's portfolio row is not found", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_missing",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_pf_x",
          mode: "payment",
          payment_status: "paid",
          payment_intent: "pi_x",
          metadata: { portfolioId: "pf_missing", kind: "portfolio" },
        },
      },
    });
    // Portfolio row not yet committed (transient read-your-write race).
    mockPortfolioFindUnique.mockResolvedValue(null);

    const res = await POST(makeReq());

    // checkout.session.completed is retry-on-failure → 500 so Stripe redelivers
    // rather than the ledger marking succeeded and never retrying.
    expect(res.status).toBe(500);
    expect(mockMarkPaid).not.toHaveBeenCalled();
    // The ledger must NOT be marked succeeded on a thrown handler.
    expect(mockStripeEventUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ succeeded: true }),
      }),
    );
  });
});
