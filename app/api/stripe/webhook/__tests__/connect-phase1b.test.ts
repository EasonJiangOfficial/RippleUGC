import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockPlanForPriceId = vi.fn();
// D7: handleConnectedAccountPayoutEvent correlates a payout to its transfers via
// getStripe().balanceTransactions.list; D4/D4.2's rearm path reads
// getStripe().accounts.retrieve; D2(c) retrieves the LIVE PI before releasing a
// failed funding. None of these were previously exported by this mock.
const mockBalanceTransactionsList = vi.fn();
const mockAccountsRetrieve = vi.fn();
const mockPaymentIntentsRetrieve = vi.fn();
// O-1: handleConnectedAccountPayoutEvent re-retrieves the payout FRESH (webhook path) to defeat
// out-of-order delivery, so the webhook now also calls getStripe().payouts.retrieve.
const mockPayoutsRetrieve = vi.fn();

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
  getStripe: () => ({
    balanceTransactions: {
      list: (...args: unknown[]) => mockBalanceTransactionsList(...args),
    },
    accounts: {
      retrieve: (...args: unknown[]) => mockAccountsRetrieve(...args),
    },
    paymentIntents: {
      retrieve: (...args: unknown[]) => mockPaymentIntentsRetrieve(...args),
    },
    payouts: {
      retrieve: (...args: unknown[]) => mockPayoutsRetrieve(...args),
    },
  }),
}));

const mockConnectedUpdateMany = vi.fn();
const mockFundingUpdateMany = vi.fn();
// K-4: the dispute/refund handlers now read status before + after the CAS (in one tx).
const mockFundingFindUnique = vi.fn();
// D2(a)+(b): funding-webhook handlers now load OWNED candidates via findMany
// (full ownership predicate) before updateMany-ing each by id.
const mockFundingFindMany = vi.fn();
const mockPayoutTransferUpdateMany = vi.fn();
const mockStripeEventLedgerCreate = vi.fn();
const mockStripeEventLedgerUpdate = vi.fn();
const mockStripeEventLedgerFindUnique = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
const mockPayoutTransferFindMany = vi.fn();
// I-5: the dispute-created handler aggregates the cycle's TRANSFERRED transfers to
// decide the alert wording; per-funding CAS flips DISPUTED only from a non-REFUNDED state.
const mockPayoutTransferAggregate = vi.fn();
const mockPaymentFindFirst = vi.fn();
// D8: the PAID path runs a $transaction that reads settling rows + confirms the
// sentinel Payment.
const mockTransaction = vi.fn();
const mockPaymentUpdateMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedPayoutAccount: {
      updateMany: (...args: unknown[]) => mockConnectedUpdateMany(...args),
    },
    payCycleFunding: {
      updateMany: (...args: unknown[]) => mockFundingUpdateMany(...args),
      findMany: (...args: unknown[]) => mockFundingFindMany(...args),
      findUnique: (...args: unknown[]) => mockFundingFindUnique(...args),
    },
    payoutTransfer: {
      updateMany: (...args: unknown[]) => mockPayoutTransferUpdateMany(...args),
      update: vi.fn(),
      // F5(b): the account.updated case re-arms INELIGIBLE transfers when READY.
      // D8: also read inside the payout.paid $transaction as the settling scan.
      findMany: (...args: unknown[]) => mockPayoutTransferFindMany(...args),
      // I-5: dispute-created aggregates TRANSFERRED transfers for the alert wording.
      aggregate: (...args: unknown[]) => mockPayoutTransferAggregate(...args),
    },
    payment: {
      findFirst: (...args: unknown[]) => mockPaymentFindFirst(...args),
      updateMany: (...args: unknown[]) => mockPaymentUpdateMany(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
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

// Escrow epic U2: the webhook dispatch also calls these escrow-deposit
// handlers alongside the (unmocked, real) Connect funding ones this file
// exercises. None of this file's fixtures are escrow deposits, and its
// prisma mock above has no `escrowDeposit` delegate — stub the whole module.
vi.mock("@/lib/escrow/deposits", () => ({
  handleEscrowDepositPaymentIntentProcessing: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentSucceeded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentFailed: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeRefunded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeDisputeCreated: vi.fn(async () => ({ matched: false })),
}));

const mockHandleEscrowConnectReversed = vi.fn();
vi.mock("@/lib/escrow/connect-webhook", () => ({
  handleEscrowConnectTransferReversed: (...args: unknown[]) =>
    mockHandleEscrowConnectReversed(...args),
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: vi.fn(),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/entitlement", () => ({
  isPortfolioFreeForEmail: vi.fn(),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);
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
    // K-4: default status reads for the dispute/refund before+after CAS. Per funding the
    // handler reads twice (before, after); a genuine dispute moves FUNDS_AVAILABLE→DISPUTED
    // and a refund moves FUNDS_AVAILABLE→REFUNDED. Odd calls (before) = FUNDS_AVAILABLE; the
    // committed value is derived by the handler from the CAS, so the after-read returning the
    // same collected state is harmless for these tests (they assert the CAS predicate, not
    // the alert wording). Reset + fixed value keeps it deterministic across tests.
    mockFundingFindUnique.mockReset();
    mockFundingFindUnique.mockResolvedValue({ status: "FUNDS_AVAILABLE" });
    mockPayoutTransferUpdateMany.mockResolvedValue({ count: 1 });
    // Default: the transfer is NOT an escrow transfer (no escrowPaymentId).
    mockHandleEscrowConnectReversed.mockResolvedValue({ matched: false, reversed: false });
    // F5(b) re-arm: no INELIGIBLE transfers waiting unless a test overrides.
    mockPayoutTransferFindMany.mockResolvedValue([]);
    mockPaymentFindFirst.mockResolvedValue(null);
    mockPlanForPriceId.mockReturnValue("PRO");
    // D7: default an empty payout batch (nothing correlated) unless a test
    // overrides — mirrors the fail-safe "nothing correlated" WARN path.
    mockBalanceTransactionsList.mockResolvedValue({ data: [], has_more: false });
    // O-1: the payout handler re-retrieves the payout FRESH. Default the retrieve to ECHO the
    // requested id with status "paid" (the common case); the payout.failed test overrides it.
    mockPayoutsRetrieve.mockImplementation(async (id: string) => ({
      id,
      status: "paid",
      // Q1 (fix-round Q): settlement now REJECTS a payout with no `created` (its cross-payout
      // ordering key). Stripe always sets it — default a valid one so common-case tests settle.
      created: 1_767_000_000,
    }));
    // D4/D4.2 rearm + D2(c) live-PI check: default both live reads to FAIL
    // (fail-safe) so a test that doesn't care about rearm/release still exercises
    // the source's own error-handling path instead of throwing on an unmocked
    // `undefined` account/PI. Tests that DO exercise rearm/release override these.
    mockAccountsRetrieve.mockRejectedValue(new Error("not stubbed in this test"));
    mockPaymentIntentsRetrieve.mockRejectedValue(new Error("not stubbed in this test"));
    // D2(a)+(b): no owned funding candidates unless a test overrides.
    mockFundingFindMany.mockResolvedValue([]);
    // I-5: default the dispute-created transferred-aggregate to "no transfers sent".
    mockPayoutTransferAggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { amountCents: 0 },
    });
    // D8: the payout.paid $transaction, AND the pre-existing funding-release
    // $transaction (releaseConnectCycleToLegacyOnFundingFailure) — both share
    // this mock, so `tx` exposes every collection either one touches.
    mockPaymentUpdateMany.mockResolvedValue({ count: 0 });
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        payCycleFunding: {
          updateMany: (...args: unknown[]) => mockFundingUpdateMany(...args),
          // K-4: the dispute/refund handlers read status before + after the CAS in-tx.
          findUnique: (...args: unknown[]) => mockFundingFindUnique(...args),
        },
        payoutTransfer: {
          findMany: (...args: unknown[]) => mockPayoutTransferFindMany(...args),
          updateMany: (...args: unknown[]) => mockPayoutTransferUpdateMany(...args),
        },
        payment: {
          updateMany: (...args: unknown[]) => mockPaymentUpdateMany(...args),
        },
      }),
    );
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
    // D4.1: with a lastSyncedEventAt arg, the WHERE is now monotonic-guarded —
    // a stale/older event can never clobber a newer snapshot.
    expect(mockConnectedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          stripeAccountId: "acct_1",
          OR: [
            { lastSyncedEventAt: null },
            { lastSyncedEventAt: { lt: new Date(1_767_000_000 * 1000) } },
          ],
        },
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

  it("F4: does NOT consult the toggle to dispatch a Connect event (passive bookkeeping is never gated)", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());

    await POST(makeReq());

    // The old code gated Connect-event dispatch on getStripeConnectEnabled({fresh})
    // and 200-ack-dropped it while OFF. F4 removed that gate: the kill switch gates
    // INITIATION of debits/transfers, not lifecycle bookkeeping. The webhook lane
    // must not consult the toggle at all — a stale/OFF toggle can never drop an
    // in-flight lifecycle event again.
    expect(mockGetStripeConnectEnabled).not.toHaveBeenCalled();
  });

  it("F4: an OFF toggle STILL dispatches the Connect event (in-flight bookkeeping is not dropped)", async () => {
    const POST = await loadPost();
    // Even with the global toggle OFF, a payout.failed / transfer.reversed /
    // account.updated for money already in flight must be recorded — a 200-ack
    // with no dispatch would permanently drop it (Stripe never retries a 200).
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockConstructEvent.mockReturnValue(accountUpdatedEvent());

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // The account.updated sync RAN despite OFF.
    expect(mockConnectedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          stripeAccountId: "acct_1",
          OR: [
            { lastSyncedEventAt: null },
            { lastSyncedEventAt: { lt: new Date(1_767_000_000 * 1000) } },
          ],
        },
        data: expect.objectContaining({ status: "READY" }),
      }),
    );
    // And the toggle was never consulted on the dispatch path.
    expect(mockGetStripeConnectEnabled).not.toHaveBeenCalled();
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
    // D2(a)+(b): the succeeded handler now loads OWNED candidates first — full
    // predicate (kind, payCycleId, brandId, usd, exact amount) — before advancing
    // each by id.
    mockFundingFindMany.mockResolvedValue([
      { id: "funding-1", payCycleId: "cycle-1", brandId: "brand-1", totalAmountCents: 10_000 },
    ]);
    mockConstructEvent.mockReturnValue({
      id: "evt_pi_succeeded",
      type: "payment_intent.succeeded",
      livemode: false,
      created: 1_767_000_001,
      data: {
        object: {
          id: "pi_funding_1",
          status: "succeeded",
          currency: "usd",
          amount: 10_000,
          metadata: {
            kind: "pay_cycle_funding",
            payCycleId: "cycle-1",
            brandId: "brand-1",
          },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockFundingUpdateMany).toHaveBeenCalledWith({
      where: { id: "funding-1", status: { in: ["PENDING", "PAYMENT_PROCESSING"] } },
      data: {
        stripePaymentIntentId: "pi_funding_1",
        status: "PAYMENT_SUCCEEDED",
      },
    });
    expect(mockFundingUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FUNDS_AVAILABLE" }),
      }),
    );
  });

  // ── Codex test 4 / D2: the funding-webhook ownership matrix ─────────────
  it("Codex test 4(a): a connected-account PI (event.account set) never mutates our funding", async () => {
    const POST = await loadPost();
    mockFundingFindMany.mockResolvedValue([
      { id: "funding-1", payCycleId: "cycle-1", brandId: "brand-1", totalAmountCents: 10_000 },
    ]);
    mockConstructEvent.mockReturnValue({
      id: "evt_pi_connected",
      type: "payment_intent.succeeded",
      livemode: false,
      account: "acct_connected", // a connected-account PI can never be our funding
      created: 1_767_000_006,
      data: {
        object: {
          id: "pi_connected_1",
          status: "succeeded",
          currency: "usd",
          amount: 10_000,
          metadata: {
            kind: "pay_cycle_funding",
            payCycleId: "cycle-1",
            brandId: "brand-1",
          },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // Rejected BEFORE even querying candidates.
    expect(mockFundingFindMany).not.toHaveBeenCalled();
    expect(mockFundingUpdateMany).not.toHaveBeenCalled();
  });

  it("Codex test 4(b): a PI whose kind/brandId/currency/amount doesn't match the funding row is never mutated", async () => {
    const POST = await loadPost();
    mockFundingFindMany.mockResolvedValue([
      { id: "funding-1", payCycleId: "cycle-1", brandId: "brand-1", totalAmountCents: 10_000 },
    ]);
    const base = {
      id: "pi_mismatch",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-1",
      },
    };
    const mismatches: Array<Record<string, unknown>> = [
      { ...base, metadata: { ...base.metadata, kind: "something_else" } },
      { ...base, metadata: { ...base.metadata, brandId: "brand-OTHER" } },
      { ...base, currency: "eur" },
      { ...base, amount: 9_999 },
    ];

    for (const [i, object] of mismatches.entries()) {
      mockFundingUpdateMany.mockClear();
      mockConstructEvent.mockReturnValue({
        id: `evt_mismatch_${i}`,
        type: "payment_intent.succeeded",
        livemode: false,
        created: 1_767_000_007 + i,
        data: { object },
      });
      const res = await POST(makeReq());
      expect(res.status).toBe(200);
      expect(mockFundingUpdateMany).not.toHaveBeenCalled();
    }
  });

  it("Codex test 4(d) / D2(c): payment_intent.payment_failed does NOT release when the LIVE PI has actually succeeded", async () => {
    const POST = await loadPost();
    mockFundingFindMany.mockResolvedValue([
      { id: "funding-1", payCycleId: "cycle-1", brandId: "brand-1", totalAmountCents: 10_000 },
    ]);
    // The webhook-delivered object says the PI failed, but a LIVE retrieve
    // disagrees (a transient failure that later succeeded, or a stale/misdelivered
    // event) — the release is IRREVERSIBLE, so it must never fire on stale data.
    mockPaymentIntentsRetrieve.mockResolvedValue({
      id: "pi_funding_1",
      status: "succeeded",
      currency: "usd",
      amount: 10_000,
      metadata: {
        kind: "pay_cycle_funding",
        payCycleId: "cycle-1",
        brandId: "brand-1",
      },
    });
    mockConstructEvent.mockReturnValue({
      id: "evt_pi_failed_stale",
      type: "payment_intent.payment_failed",
      livemode: false,
      created: 1_767_000_020,
      data: {
        object: {
          id: "pi_funding_1",
          status: "requires_payment_method",
          currency: "usd",
          amount: 10_000,
          metadata: {
            kind: "pay_cycle_funding",
            payCycleId: "cycle-1",
            brandId: "brand-1",
          },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockPaymentIntentsRetrieve).toHaveBeenCalledWith("pi_funding_1");
    // No release transaction fired at all.
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockFundingUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("F4 / Codex test 6: an in-flight transfer.reversed is recorded even while the toggle is OFF", async () => {
    const POST = await loadPost();
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    mockConstructEvent.mockReturnValue({
      id: "evt_transfer_reversed",
      type: "transfer.reversed",
      livemode: false,
      created: 1_767_000_010,
      data: {
        object: {
          id: "tr_1",
          reversed: true,
          metadata: { payoutTransferId: "pt_1", payCycleId: "cycle-1", userId: "u1" },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // A reversal of money that already left the platform MUST still be recorded.
    expect(mockPayoutTransferUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          transferStatus: "REVERSED",
          payoutStatus: "FAILED",
        }),
      }),
    );
  });

  it("routes a reversed ESCROW transfer to the escrow reversal handler", async () => {
    // The gap this closes: the escrow Connect leg creates no PayoutTransfer row,
    // so handlePayoutTransferEvent matched zero rows and the reversal was
    // silently dropped — the brand's escrow stayed debited for returned money.
    const POST = await loadPost();
    mockHandleEscrowConnectReversed.mockResolvedValue({ matched: true, reversed: true });
    mockConstructEvent.mockReturnValue({
      id: "evt_escrow_transfer_reversed",
      type: "transfer.reversed",
      livemode: false,
      created: 1_767_000_010,
      data: {
        object: {
          id: "tr_escrow_1",
          amount: 5_000,
          amount_reversed: 5_000,
          reversed: true,
          metadata: { escrowPaymentId: "pay-1", payCycleId: "cycle-1" },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleEscrowConnectReversed).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "tr_escrow_1",
        metadata: expect.objectContaining({ escrowPaymentId: "pay-1" }),
      }),
      "transfer.reversed",
    );
  });

  it("does NOT route a non-reversed transfer.created to the escrow reversal handler", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue({
      id: "evt_escrow_transfer_created",
      type: "transfer.created",
      livemode: false,
      created: 1_767_000_010,
      data: {
        object: {
          id: "tr_escrow_1",
          amount: 5_000,
          amount_reversed: 0,
          reversed: false,
          metadata: { escrowPaymentId: "pay-1", payCycleId: "cycle-1" },
        },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockHandleEscrowConnectReversed).not.toHaveBeenCalled();
  });

  it("F4 / Codex test 6: an in-flight payout.failed is recorded even while the toggle is OFF", async () => {
    const POST = await loadPost();
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    // D7: correlation to the payout's balance transactions is NOT gated by the
    // toggle — it must still run while OFF (it's detection, not initiation).
    mockBalanceTransactionsList.mockResolvedValue({
      data: [{ source: "tr_1" }],
      has_more: false,
    });
    // O-1: the fresh retrieve is authoritative — return the failed status.
    // Q1: include `created` — settlement now rejects a payout without it.
    mockPayoutsRetrieve.mockResolvedValue({
      id: "po_1",
      status: "failed",
      failure_message: "R01",
      created: 1_767_000_011,
    });
    mockConstructEvent.mockReturnValue({
      id: "evt_payout_failed",
      type: "payout.failed",
      livemode: false,
      account: "acct_creator_1",
      created: 1_767_000_011,
      data: { object: { id: "po_1", object: "payout", status: "failed", failure_message: "R01" } },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockBalanceTransactionsList).toHaveBeenCalledWith(
      expect.objectContaining({ payout: "po_1", limit: 100 }),
      { stripeAccount: "acct_creator_1" },
    );
    expect(mockPayoutTransferUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ stripeTransferId: { in: ["tr_1"] } }),
        data: expect.objectContaining({ payoutStatus: "FAILED" }),
      }),
    );
  });

  it("F4(b) + Codex B3: OUR funding charge dispute (no event.account) records DISPUTED even while the toggle is OFF", async () => {
    const POST = await loadPost();
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    // Codex B3: the funding PaymentIntent is created on the PLATFORM account, so a
    // dispute on OUR ACH funding charge arrives with NO event.account. The webhook
    // tries the funding handler FIRST on a platform-scoped dispute; F4 keeps that
    // bookkeeping running even while the kill switch is OFF (a chargeback on money
    // already collected must never be dropped — the webhook 200-acks it).
    // I-5: the handler loads matched fundings, then flips DISPUTED via a per-funding
    // MONOTONIC CAS (only from a non-REFUNDED state), not a single bulk updateMany.
    mockFundingFindMany.mockResolvedValue([
      { id: "funding-pi1", payCycleId: "cycle-pi1" },
    ]);
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute",
      type: "charge.dispute.created",
      livemode: false,
      created: 1_767_000_012,
      data: {
        object: { id: "dp_1", charge: { id: "ch_1", payment_intent: "pi_1" } },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // Matched fundings are loaded by PI, then flipped per-funding under the monotonic CAS.
    expect(mockFundingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { stripePaymentIntentId: "pi_1" } }),
    );
    expect(mockFundingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "funding-pi1", status: { not: "REFUNDED" } },
        data: { status: "DISPUTED" },
      }),
    );
  });

  it("Codex B3: a connected-account dispute (event.account SET) does NOT touch funding — creator's own dispute", async () => {
    const POST = await loadPost();
    mockConstructEvent.mockReturnValue({
      id: "evt_dispute_connected",
      type: "charge.dispute.created",
      livemode: false,
      account: "acct_connected", // creator's OWN account activity
      created: 1_767_000_013,
      data: {
        object: { id: "dp_2", charge: { id: "ch_2", payment_intent: "pi_2" } },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // No-op: a connected-account dispute is neither our funding charge nor a
    // platform plan/portfolio charge. Mutation-smoke: route event.account to the
    // funding handler (the old wrong behavior) and the DISPUTED write appears → RED.
    expect(mockFundingUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "DISPUTED" } }),
    );
  });

  it("connected-account payout.paid marks transferred rows PAID to bank and confirms the sentinel Payment", async () => {
    const POST = await loadPost();
    mockBalanceTransactionsList.mockResolvedValue({
      data: [{ source: "tr_1" }],
      has_more: false,
    });
    // D8: the (payCycleId, userId) pairs the $transaction reads BEFORE the flip.
    mockPayoutTransferFindMany.mockResolvedValue([
      { payCycleId: "cycle-1", userId: "creator-1" },
    ]);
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
    // F-P1/F-P3: the flip is the direction-aware CAS (batchBase spread into an OR guard) and
    // PERSISTS the payout provenance (stripePayoutId/eventCreated/payoutStatusUpdatedAt).
    expect(mockPayoutTransferUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          transferStatus: "TRANSFERRED",
          stripeTransferId: { in: ["tr_1"] },
          user: {
            connectedPayoutAccount: {
              stripeAccountId: "acct_creator_1",
            },
          },
        }),
        data: expect.objectContaining({
          payoutStatus: "PAID",
          failureReason: null,
          stripePayoutId: "po_1",
          eventCreated: expect.any(Number),
          payoutStatusUpdatedAt: expect.any(Date),
        }),
      }),
    );
    // F-P3: the sentinel confirm is ONE batched update keyed by creator + settled cycle ids.
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payCycleId: { in: ["cycle-1"] },
          creatorId: { in: ["creator-1"] },
          provider: "STRIPE_CONNECT",
          status: { in: ["PENDING", "APPROVED", "SENT"] },
        }),
        data: expect.objectContaining({ status: "CONFIRMED" }),
      }),
    );
  });
});
