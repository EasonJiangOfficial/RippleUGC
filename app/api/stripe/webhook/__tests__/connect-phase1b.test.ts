import { beforeEach, describe, expect, it, vi } from "vitest";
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

const mockConnectedUpdateMany = vi.fn();
const mockFundingUpdateMany = vi.fn();
const mockPayoutTransferUpdateMany = vi.fn();
const mockStripeEventLedgerCreate = vi.fn();
const mockStripeEventLedgerUpdate = vi.fn();
const mockStripeEventLedgerFindUnique = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedPayoutAccount: {
      updateMany: (...args: unknown[]) => mockConnectedUpdateMany(...args),
    },
    payCycleFunding: {
      updateMany: (...args: unknown[]) => mockFundingUpdateMany(...args),
    },
    payoutTransfer: {
      updateMany: (...args: unknown[]) => mockPayoutTransferUpdateMany(...args),
      update: vi.fn(),
    },
    stripeEventLedger: {
      create: (...args: unknown[]) => mockStripeEventLedgerCreate(...args),
      update: (...args: unknown[]) => mockStripeEventLedgerUpdate(...args),
      findUnique: (...args: unknown[]) => mockStripeEventLedgerFindUnique(...args),
    },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
    user: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    portfolio: { findUnique: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: vi.fn(),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/entitlement", () => ({
  isPortfolioFreeForEmail: vi.fn(),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));
const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

function makeReq(): NextRequest {
  const headers = new Headers({ "stripe-signature": "sig" });
  return new NextRequest("https://app.example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

function accountUpdatedEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt_account_updated",
    type: "account.updated",
    livemode: false,
    created: 1_767_000_000,
    data: {
      object: {
        id: "acct_1",
        country: "US",
        payouts_enabled: true,
        details_submitted: true,
        capabilities: { transfers: "active" },
        requirements: { currently_due: [], past_due: [] },
        external_accounts: { data: [{ last4: "4242" }] },
        settings: { payouts: { schedule: { interval: "daily" } } },
        ...overrides,
      },
    },
  };
}

async function loadPost() {
  vi.resetModules();
  process.env.STRIPE_SECRET_KEY = "sk_test_123";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  const mod = await import("../route");
  return mod.POST;
}

describe("POST /api/stripe/webhook — Stripe Connect Phase 1b", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    mockStripeEventLedgerCreate.mockResolvedValue({ stripeEventId: "evt_account_updated" });
    mockStripeEventLedgerUpdate.mockResolvedValue({});
    // Default: a duplicate row whose prior attempt already succeeded.
    mockStripeEventLedgerFindUnique.mockResolvedValue({ processedAt: new Date() });
    mockStripeEventUpsert.mockResolvedValue({ id: "stripe_event_1", succeeded: false });
    mockStripeEventUpdate.mockResolvedValue({});
    mockConnectedUpdateMany.mockResolvedValue({ count: 1 });
    mockFundingUpdateMany.mockResolvedValue({ count: 1 });
    mockPayoutTransferUpdateMany.mockResolvedValue({ count: 1 });
    mockPlanForPriceId.mockReturnValue("PRO");
  });

  it("rejects a bad Stripe signature", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockImplementation(() => {
      throw new Error("bad sig");
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(400);
    expect(mockStripeEventLedgerCreate).not.toHaveBeenCalled();
  });

  it("rejects livemode events when the app is using a test-mode key", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue({
      ...accountUpdatedEvent(),
      livemode: true,
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(400);
    expect(mockConnectedUpdateMany).not.toHaveBeenCalled();
    expect(mockStripeEventLedgerCreate).not.toHaveBeenCalled();
  });

  it("syncs ConnectedPayoutAccount fields for a valid account.updated event", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockStripeEventLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stripeEventId: "evt_account_updated",
          type: "account.updated",
        }),
      }),
    );
    expect(mockConnectedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeAccountId: "acct_1" },
        data: expect.objectContaining({
          payoutsEnabled: true,
          transfersActive: true,
          detailsSubmitted: true,
          requirementsCurrentlyDue: [],
          requirementsPastDue: [],
          externalAccountLast4: "4242",
          status: "READY",
        }),
      }),
    );
    expect(
      mockStripeEventLedgerCreate.mock.invocationCallOrder[0],
    ).toBeLessThan(mockConnectedUpdateMany.mock.invocationCallOrder[0]);
  });

  it("gates the Connect-event branch on a FRESH toggle read (no stale-cache drop window)", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());

    await POST(makeReq());

    // FRESH read is what prevents a stale OFF cache from ack-and-dropping a real
    // Connect event right after Connect is enabled. A cached read would be
    // getStripeConnectEnabled() with no args — this asserts { fresh: true }.
    expect(mockGetStripeConnectEnabled).toHaveBeenCalledWith({ fresh: true });
  });

  it("toggle OFF (fresh) acks + ledgers the Connect event WITHOUT dispatching it", async () => {
    const POST = await loadPost();
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());

    const res = await POST(makeReq());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual(
      expect.objectContaining({ received: true, disabled: true }),
    );
    // Inert while OFF: the account.updated sync must NOT run.
    expect(mockConnectedUpdateMany).not.toHaveBeenCalled();
    // Still read FRESH (the whole point — no stale window either direction).
    expect(mockGetStripeConnectEnabled).toHaveBeenCalledWith({ fresh: true });
  });

  it("dedupes a repeated StripeEventLedger id and skips reprocessing", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());
    mockStripeEventLedgerCreate
      .mockResolvedValueOnce({ stripeEventId: "evt_account_updated" })
      .mockRejectedValueOnce(Object.assign(new Error("duplicate"), { code: "P2002" }));

    const first = await POST(makeReq());
    const second = await POST(makeReq());
    const json = await second.json();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(json).toEqual({ ok: true, alreadyProcessed: true });
    expect(mockConnectedUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockStripeEventUpsert).toHaveBeenCalledTimes(1);
  });

  it("re-dispatches a duplicate ledger row whose prior attempt never finished (processedAt null)", async () => {
    // M4: a transiently-failed first attempt (500 → Stripe retry) leaves the
    // ledger row inserted but unprocessed. The redelivery must NOT short-circuit
    // on "duplicate" alone — it must re-run the handler so the never-applied
    // Connect event actually lands.
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());
    mockStripeEventLedgerCreate.mockRejectedValue(
      Object.assign(new Error("duplicate"), { code: "P2002" }),
    );
    mockStripeEventLedgerFindUnique.mockResolvedValue({ processedAt: null });

    const res = await POST(makeReq());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).not.toEqual({ ok: true, alreadyProcessed: true });
    // The handler re-ran: the account sync fired despite the duplicate ledger row.
    expect(mockConnectedUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("payment_intent.succeeded advances funding only to PAYMENT_SUCCEEDED", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue({
      id: "evt_pi_succeeded",
      type: "payment_intent.succeeded",
      livemode: false,
      created: 1_767_000_001,
      data: {
        object: {
          id: "pi_funding_1",
          status: "succeeded",
          metadata: { payCycleId: "cycle-1", brandId: "brand-1" },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockFundingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["PENDING", "PAYMENT_PROCESSING"] },
        }),
        data: {
          stripePaymentIntentId: "pi_funding_1",
          status: "PAYMENT_SUCCEEDED",
        },
      }),
    );
    expect(mockFundingUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  it("connected-account payout.paid marks transferred rows PAID to bank", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue({
      id: "evt_payout_paid",
      type: "payout.paid",
      livemode: false,
      account: "acct_creator_1",
      created: 1_767_000_002,
      data: {
        object: {
          id: "po_1",
          object: "payout",
          status: "paid",
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockPayoutTransferUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: "TRANSFERRED",
          user: {
            connectedPayoutAccount: {
              stripeAccountId: "acct_creator_1",
            },
          },
        }),
        data: { payoutStatus: "PAID", failureReason: null },
      }),
    );
  });
});
