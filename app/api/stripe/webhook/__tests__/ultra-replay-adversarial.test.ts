/**
 * AREA stripe — ADVERSARIAL webhook replay pins for a residual ULTRA row.
 *
 * ═══ WHAT SPEC Q17 CHANGED HERE ═══════════════════════════════════════════
 * These tests were written when an admin Ultra-approve CANCELLED the creator's
 * legacy PRO/MAX sub. Stripe redelivers events for a cancelled sub for up to
 * three days, and an activation replay would have written `plan: "PRO"` over
 * the operator-granted ULTRA tier — a real downgrade. `activatePro` therefore
 * carried a `preserveUltra` branch that omitted the `plan` key entirely.
 *
 * Q17 deleted the tier AND the approve-time cancel, so both halves of that
 * hazard are gone: there is no higher tier to protect, and the subscription the
 * events describe is the creator's LIVE, PAYING one. `preserveUltra` is deleted
 * with the tier, so an activation replay now writes the mapped plan like any
 * other user.
 *
 * The tests are kept and inverted rather than dropped, because the write
 * payload is still worth pinning EXACTLY — a residual ULTRA row (the Postgres
 * enum tombstone) must land on the fold target MAX or its own mapped tier, never
 * on something unrepresentable. What each class does now:
 *
 *   - invoice.paid / checkout.session.completed / subscription.updated-ACTIVE
 *     replays re-stamp billing metadata AND the mapped `plan`, asserted with
 *     toEqual so the exact payload is pinned;
 *   - subscription.deleted / updated-CANCELED replays still only write through
 *     an updateMany whose WHERE pins plan IN (LITE, PRO, MAX) + the exact sub id —
 *     UNCHANGED, and a residual ULTRA row still matches 0 rows there;
 *   - a redelivered event whose ledger row already succeeded short-circuits
 *     BEFORE any Stripe retrieve or user write (true replay idempotency).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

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

// The creator the admin just approved: plan ULTRA, legacy sub pointer already
// nulled by the guarded post-approve cleanup.
const ultraUser = {
  id: "u_ultra",
  plan: "ULTRA",
  stripeCustomerId: "cus_ultra",
  stripeSubscriptionId: null,
  stripePriceId: null,
  planExpiresAt: null,
};

const legacySub = {
  id: "sub_legacy_123",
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
  mockStripeEventUpsert.mockResolvedValue({ id: "ledger_row", succeeded: false });
  mockStripeEventUpdate.mockResolvedValue({});
  mockPlanForPriceId.mockReturnValue("PRO");
  mockUserFindMany.mockResolvedValue([ultraUser]);
  mockUserUpdate.mockResolvedValue({});
  mockUserUpdateMany.mockResolvedValue({ count: 0 });
  mockRestoreCampaigns.mockResolvedValue(undefined);
});

describe("replayed activation events for the canceled legacy sub keep ULTRA", () => {
  it("invoice.paid replay of the approval-CANCELED legacy sub is inert — no write, plan stays ULTRA", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay_invoice",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_ultra",
          amount_paid: 0,
          parent: {
            subscription_details: { subscription: "sub_legacy_123" },
          },
        },
      },
    });
    // Realistic replay: the legacy sub was canceled at approval, so a late
    // invoice.paid redelivery retrieves it as `canceled`. The invoice.paid
    // live-status gate skips it BEFORE any activation — no re-stamp, no
    // downgrade. Under A1 the double-billing neutralizer only fires on a
    // still-BILLABLE sub (pinned in ultra-double-billing.test.ts); a canceled
    // replay is inert. Plan stays ULTRA either way.
    mockSubRetrieve.mockResolvedValue({ ...legacySub, status: "canceled" });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    // Replay dedup is keyed on the Stripe event id.
    expect(mockStripeEventUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeEventId: "evt_replay_invoice" },
      }),
    );
    // A since-canceled sub never (re)stamps billing nor downgrades ULTRA.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("checkout.session.completed REPLAY writes the MAPPED plan (the preserveUltra omission is gone)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay_checkout",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "subscription",
          customer: "cus_ultra",
          subscription: "sub_legacy_123",
        },
      },
    });
    // A redelivered completed-Checkout retrieves a cancelled sub (inert). It
    // falls through to the ordinary re-stamp, which now includes `plan` — the
    // price maps to MAX, which is also exactly where the ULTRA tombstone folds,
    // so this write is a lateral no-op in EFFECT as well as a legal one.
    mockSubRetrieve.mockResolvedValue({
      ...legacySub,
      status: "canceled",
      items: { data: [{ price: { id: "price_max_monthly" } }] },
    });
    mockPlanForPriceId.mockReturnValue("MAX");

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u_ultra" },
      data: {
        plan: "MAX",
        stripeSubscriptionId: "sub_legacy_123",
        stripePriceId: "price_max_monthly",
        // This fixture's price carries no unit_amount/recurring, so the billed
        // amount is genuinely UNKNOWN and must be written as null — never as 0,
        // which would read as "this customer pays nothing".
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
        trialDecisionMade: true,
      },
    });
  });

  it("customer.subscription.updated (status ACTIVE, a late renewal replay) also writes the mapped plan", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay_upd_active",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_legacy_123",
          customer: "cus_ultra",
          status: "active",
          cancel_at: null,
          created: 1_700_000_000,
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      },
    });
    // S3: the updated-active lane re-retrieves the LIVE sub. A still-active
    // subscription is a PAYING customer, and post-Q17 that subscription is what
    // entitles them — so re-stamping the mapped plan (PRO here) is the correct
    // outcome, not a downgrade. The live retrieve returns the same active sub.
    mockSubRetrieve.mockResolvedValue({
      id: "sub_legacy_123",
      customer: "cus_ultra",
      status: "active",
      cancel_at: null,
      created: 1_700_000_000,
      items: { data: [{ price: { id: "price_pro_monthly" } }] },
    });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u_ultra" },
      data: {
        plan: "PRO",
        stripeSubscriptionId: "sub_legacy_123",
        stripePriceId: "price_pro_monthly",
        // This fixture's price carries no unit_amount/recurring, so the billed
        // amount is genuinely UNKNOWN and must be written as null — never as 0,
        // which would read as "this customer pays nothing".
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
        trialDecisionMade: true,
      },
    });
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });
});

describe("replayed cancellation events for the legacy sub can never downgrade ULTRA", () => {
  it("customer.subscription.deleted: downgrade goes through ONE guarded updateMany pinning the SOLD tiers + the sub id", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay_deleted",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_legacy_123",
          customer: "cus_ultra",
          status: "canceled",
        },
      },
    });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    // EXACT guarded write: an ULTRA row (plan ULTRA, sub pointer null) can
    // match neither the sub-id pin nor the plan pin.
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "u_ultra",
        stripeSubscriptionId: "sub_legacy_123",
        plan: { in: ["LITE", "PRO", "MAX"] },
      },
      data: {
        plan: "FREE",
        stripeSubscriptionId: null,
        stripePriceId: null,
        // Cleared with the price id — a retained billed amount would keep
        // pricing a user who no longer has a subscription.
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
        trialEndsAt: null,
      },
    });
    // count === 0 → skipped: no unguarded user.update ever runs.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("customer.subscription.updated (status canceled) replay: same guarded write, no downgrade lands", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay_upd_canceled",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_legacy_123",
          customer: "cus_ultra",
          status: "canceled",
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      },
    });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "u_ultra",
        stripeSubscriptionId: "sub_legacy_123",
        plan: { in: ["LITE", "PRO", "MAX"] },
      },
      data: {
        plan: "FREE",
        stripeSubscriptionId: null,
        stripePriceId: null,
        // Cleared with the price id — a retained billed amount would keep
        // pricing a user who no longer has a subscription.
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
        trialEndsAt: null,
      },
    });
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
});

describe("ledger-level replay idempotency", () => {
  it("a redelivery whose ledger row already succeeded short-circuits with 200 and runs NO side effects", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_already_done",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_ultra",
          amount_paid: 0,
          parent: {
            subscription_details: { subscription: "sub_legacy_123" },
          },
        },
      },
    });
    mockStripeEventUpsert.mockResolvedValueOnce({
      id: "ledger_row",
      succeeded: true,
    });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, alreadyProcessed: true });
    // The handler never ran: no Stripe retrieve, no user writes, no
    // "processed" ledger update.
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockStripeEventUpdate).not.toHaveBeenCalled();
  });
});
