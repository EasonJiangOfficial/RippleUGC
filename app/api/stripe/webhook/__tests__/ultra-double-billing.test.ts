/**
 * AREA stripe (Codex Inc 9 finding) — ULTRA double-billing guard at the webhook.
 *
 * A creator can open a PRO/MAX Checkout session BEFORE their Ultra application
 * is approved and complete it AFTER. The admin approve runs the one-shot
 * legacy-sub cancel against the billing pointers that existed AT approval time,
 * so it never sees this Checkout's brand-new subscription. When the Checkout
 * completes, `checkout.session.completed` (or the async settle) fires for a
 * BRAND-NEW live PRO/MAX sub — `activatePro` would keep plan=ULTRA yet leave
 * that sub live and billing (double-billing).
 *
 * These tests pin the neutralization: a completed-Checkout that resolves to an
 * ULTRA user whose just-created subscription is a genuinely BILLABLE legacy
 * PRO/MAX sub is CANCELED immediately, alerted, and NEVER recorded as the
 * ULTRA user's billing pointer (activatePro is skipped). A non-ULTRA user, or
 * an already-canceled REPLAY, is untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockSubCancel = vi.fn();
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
      cancel: (...args: unknown[]) => mockSubCancel(...args),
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
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

function makeReq(body: string): NextRequest {
  const headers = new Headers();
  headers.set("stripe-signature", "sig");
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body,
  });
}

const ultraUser = { id: "u_ultra", plan: "ULTRA" };

/** A brand-new live PRO sub minted by the Checkout the creator opened pre-approval. */
const liveProSub = {
  id: "sub_new_live",
  status: "active",
  cancel_at: null,
  created: 1_700_000_000,
  customer: "cus_ultra",
  items: { data: [{ price: { id: "price_pro_monthly" } }] },
};

function checkoutEvent(type: string, id: string) {
  return {
    id,
    type,
    data: {
      object: {
        mode: "subscription",
        customer: "cus_ultra",
        subscription: "sub_new_live",
        payment_status: "paid",
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockStripeEventUpsert.mockResolvedValue({ id: "ledger_row", succeeded: false });
  mockStripeEventUpdate.mockResolvedValue({});
  mockPlanForPriceId.mockReturnValue("PRO");
  mockUserFindMany.mockResolvedValue([ultraUser]);
  mockUserUpdate.mockResolvedValue({});
  mockUserUpdateMany.mockResolvedValue({ count: 0 });
  mockSubRetrieve.mockResolvedValue(liveProSub);
  mockSubCancel.mockResolvedValue({});
  mockRestoreCampaigns.mockResolvedValue(undefined);
});

describe("checkout.session.completed — ULTRA double-billing guard", () => {
  it("cancels the LIVE legacy PRO sub, records NO billing pointer, and WARN-alerts", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.completed", "evt_dbl_pro"),
    );

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    // The just-created live sub is canceled EXACTLY once — this stops the
    // double-billing at the source.
    expect(mockSubCancel).toHaveBeenCalledTimes(1);
    expect(mockSubCancel).toHaveBeenCalledWith("sub_new_live", {
      prorate: false,
    });
    // activatePro is SKIPPED — the live self-serve sub is never re-stamped as
    // the ULTRA user's billing pointer.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    // Admin visibility (auto-remediated → WARN), entity-scoped to the creator.
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityType: "user",
        entityId: "u_ultra",
        context: expect.objectContaining({
          subscriptionId: "sub_new_live",
          plan: "PRO",
          status: "active",
        }),
      }),
    );
  });

  it("also neutralizes on checkout.session.async_payment_succeeded (a trialing MAX sub)", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.async_payment_succeeded", "evt_dbl_async"),
    );
    mockSubRetrieve.mockResolvedValue({
      ...liveProSub,
      status: "trialing",
      items: { data: [{ price: { id: "price_max_monthly" } }] },
    });
    mockPlanForPriceId.mockReturnValue("MAX");

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockSubCancel).toHaveBeenCalledExactlyOnceWith("sub_new_live", {
      prorate: false,
    });
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", entityId: "u_ultra" }),
    );
  });

  it("(G2) TRANSIENT cancel failure → RETHROWS: 500, CRITICAL alert once, activatePro NOT called, ledger NOT marked succeeded", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.completed", "evt_dbl_fail"),
    );
    // A transient / unclassified failure (no statusCode, no type) — e.g. the
    // Stripe API is unreachable. A prior version SWALLOWED this (return true →
    // ledger succeeded → Stripe never redelivers), leaving the legacy sub
    // billing the ULTRA creator forever. It MUST now retry.
    mockSubCancel.mockRejectedValue(new Error("Stripe API is unreachable"));

    const res = await POST(makeReq("{}"));

    // retry-on-failure lane → 500 so Stripe redelivers and re-attempts the cancel.
    expect(res.status).toBe(500);
    expect(mockSubCancel).toHaveBeenCalledTimes(1);
    // activatePro is never reached (the rethrow exits before it) — the live
    // self-serve sub is never recorded as the ULTRA user's billing pointer.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    // The neutralizer's CRITICAL alert is recorded EXACTLY once. The dispatch
    // catch adds a SEPARATE ERROR handler-failed alert, so assert on the
    // CRITICAL severity specifically rather than the total count.
    const criticalCalls = mockRecordAlert.mock.calls.filter(
      ([a]) => (a as { severity?: string }).severity === "CRITICAL",
    );
    expect(criticalCalls).toHaveLength(1);
    expect(criticalCalls[0]![0]).toEqual(
      expect.objectContaining({
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityType: "user",
        entityId: "u_ultra",
        context: expect.objectContaining({ retryable: true }),
      }),
    );
    // The ledger is NEVER marked succeeded on the failure path (so the
    // redelivery re-runs the handler instead of fast-pathing to 200).
    const succeededWrites = mockStripeEventUpdate.mock.calls.filter(
      ([arg]) =>
        (arg as { data?: { succeeded?: boolean } }).data?.succeeded === true,
    );
    expect(succeededWrites).toHaveLength(0);
  });

  it("(G2) NON-retryable hard 4xx cancel failure → TERMINAL: 200 (no 3-day retry), CRITICAL alert, activatePro NOT called", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.completed", "evt_dbl_4xx"),
    );
    // A deterministic client error (400) fails identically on every retry, so
    // the guard alerts for manual action and ACKS rather than hammering Stripe
    // for ~3 days.
    mockSubCancel.mockRejectedValue(
      Object.assign(new Error("Cannot cancel a subscription in this state"), {
        statusCode: 400,
        type: "StripeInvalidRequestError",
      }),
    );

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockSubCancel).toHaveBeenCalledTimes(1);
    // Still never records the live sub as the ULTRA billing pointer.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    const criticalCalls = mockRecordAlert.mock.calls.filter(
      ([a]) => (a as { severity?: string }).severity === "CRITICAL",
    );
    expect(criticalCalls).toHaveLength(1);
    expect(criticalCalls[0]![0]).toEqual(
      expect.objectContaining({
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityId: "u_ultra",
        context: expect.objectContaining({ retryable: false }),
      }),
    );
  });

  it("already-canceled RACE during cancel (resource_missing) → WARN, not CRITICAL, still skips activatePro", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.completed", "evt_dbl_race"),
    );
    mockSubCancel.mockRejectedValue(
      Object.assign(new Error("No such subscription: sub_new_live"), {
        code: "resource_missing",
      }),
    );

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", entityId: "u_ultra" }),
    );
  });
});

describe("checkout.session.completed — guard does NOT fire when it shouldn't", () => {
  it("NON-ULTRA user completing a PRO Checkout activates normally (no cancel)", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.completed", "evt_free_pro"),
    );
    mockUserFindMany.mockResolvedValue([
      { id: "u_free", plan: "FREE", stripeCustomerId: "cus_ultra" },
    ]);

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    // Never cancel a legitimate self-serve purchase.
    expect(mockSubCancel).not.toHaveBeenCalled();
    // Normal activation: plan flips to PRO.
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: "PRO" }),
      }),
    );
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("ULTRA user + a CANCELED sub (delayed replay) → no cancel, no alert, preserveUltra re-stamps", async () => {
    mockConstructEvent.mockReturnValue(
      checkoutEvent("checkout.session.completed", "evt_ultra_replay"),
    );
    mockSubRetrieve.mockResolvedValue({ ...liveProSub, status: "canceled" });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    // A dead sub is inert — the guard does nothing; activatePro's preserveUltra
    // path re-stamps the (harmless) pointer with NO plan key.
    expect(mockSubCancel).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const { data } = mockUserUpdate.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect("plan" in data).toBe(false);
  });
});

// ── A1: the neutralizer is now wired into the created + invoice.paid lanes ──
// (previously only the two checkout.session.* cases), so an ULTRA creator's
// pre-approval legacy Checkout that activates via those lanes can no longer
// record a live legacy sub on top of Ultra and double-bill.
describe("customer.subscription.created — ULTRA double-billing guard (A1)", () => {
  function createdEvent(id: string) {
    return {
      id,
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_new_live",
          customer: "cus_ultra",
          status: "active",
          cancel_at: null,
          created: 1_700_000_000,
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      },
    };
  }

  it("cancels the LIVE legacy sub arriving via the created lane, skips activatePro, WARN-alerts", async () => {
    mockConstructEvent.mockReturnValue(createdEvent("evt_created_dbl"));
    // S3 retrieve returns the live active PRO sub (beforeEach default).

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockSubCancel).toHaveBeenCalledExactlyOnceWith("sub_new_live", {
      prorate: false,
    });
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityType: "user",
        entityId: "u_ultra",
        context: expect.objectContaining({
          subscriptionId: "sub_new_live",
          plan: "PRO",
          status: "active",
        }),
      }),
    );
  });

  it("NON-ULTRA user via the created lane activates normally (no cancel, no alert)", async () => {
    mockConstructEvent.mockReturnValue(createdEvent("evt_created_free"));
    mockUserFindMany.mockResolvedValue([
      { id: "u_free", plan: "FREE", stripeCustomerId: "cus_ultra" },
    ]);

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockSubCancel).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: "PRO" }),
      }),
    );
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

describe("invoice.paid — ULTRA double-billing guard (A1)", () => {
  it("cancels the LIVE legacy sub arriving via invoice.paid, skips activatePro, WARN-alerts", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_inv_dbl",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_ultra",
          amount_paid: 0,
          parent: {
            subscription_details: { subscription: "sub_new_live" },
          },
        },
      },
    });
    // invoice.paid retrieves the sub (live active PRO, beforeEach default),
    // passes the live-status gate, then the neutralizer cancels it.

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockSubCancel).toHaveBeenCalledExactlyOnceWith("sub_new_live", {
      prorate: false,
    });
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        entityId: "u_ultra",
      }),
    );
  });
});
