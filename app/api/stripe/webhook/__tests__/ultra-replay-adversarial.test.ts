/**
 * AREA stripe (Inc 9) — ADVERSARIAL webhook replay pins.
 *
 * After an admin Ultra-approve cancels a creator's legacy PRO/MAX sub, Stripe
 * WILL redeliver/replay events for that sub (retries up to 3 days). These
 * tests assert the EXACT write payloads for every replayable event class:
 *
 *   - invoice.paid / checkout.session.completed / subscription.updated-ACTIVE
 *     replays re-stamp billing metadata but the update data NEVER carries a
 *     `plan` key (preserveUltra) — asserted with toEqual, so a regression
 *     that adds `plan: "PRO"` fails loudly;
 *   - subscription.deleted / updated-CANCELED replays only ever write through
 *     an updateMany whose WHERE pins plan IN (PRO, MAX) + the exact sub id —
 *     an ULTRA row (plan ULTRA, pointer nulled) can never match;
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

  it("checkout.session.completed REPLAY (approval-canceled sub) keeps ULTRA even when the price maps to MAX", async () => {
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
    // A redelivered completed-Checkout retrieves the sub the approval already
    // canceled → status "canceled" (inert). The double-billing guard only acts
    // on a still-BILLABLE sub, so this falls through to the preserveUltra
    // re-stamp exactly as before. The LIVE double-billing case is pinned in
    // ultra-double-billing.test.ts.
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
        stripeSubscriptionId: "sub_legacy_123",
        stripePriceId: "price_max_monthly",
        planExpiresAt: null,
        trialDecisionMade: true,
      },
    });
  });

  it("customer.subscription.updated (status ACTIVE, a late renewal replay) also carries no plan key", async () => {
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
    // S3: the updated-active lane re-retrieves the LIVE sub. This lane is NOT
    // neutralized (A1 gates only created + invoice.paid), so a still-active
    // legacy sub for an ULTRA user re-stamps via preserveUltra exactly as before
    // — the plan key stays absent. The live retrieve returns the same active sub.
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
        stripeSubscriptionId: "sub_legacy_123",
        stripePriceId: "price_pro_monthly",
        planExpiresAt: null,
        trialDecisionMade: true,
      },
    });
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });
});

describe("replayed cancellation events for the legacy sub can never downgrade ULTRA", () => {
  it("customer.subscription.deleted: downgrade goes through ONE guarded updateMany pinning plan PRO/MAX + the sub id", async () => {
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
        plan: { in: ["PRO", "MAX"] },
      },
      data: {
        plan: "FREE",
        stripeSubscriptionId: null,
        stripePriceId: null,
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
        plan: { in: ["PRO", "MAX"] },
      },
      data: {
        plan: "FREE",
        stripeSubscriptionId: null,
        stripePriceId: null,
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
