/**
 * Escrow P0 verification suite — P0 #18b (M10, ROUTE-DISPATCH-ORDER level):
 * proves an escrow-deposit dispute match SHORT-CIRCUITS the webhook route's
 * generic plan/portfolio reversal alert — never both. Complements
 * deposits-integration.p0.test.ts's P0 #18a (the handler's own correctness).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: () => null,
  stripe: {
    webhooks: { constructEvent: (...args: unknown[]) => mockConstructEvent(...args) },
    charges: { retrieve: vi.fn() },
  },
}));

const mockPortfolioFindFirst = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []), update: vi.fn(), updateMany: vi.fn() },
    portfolio: { findUnique: vi.fn(), findFirst: mockPortfolioFindFirst },
    payCycleFunding: { findFirst: vi.fn(async () => null) },
    payoutTransfer: { count: vi.fn(async () => 0) },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));

const mockHandleFundingChargeDisputeCreated = vi.hoisted(() => vi.fn(async () => ({ count: 0 })));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  handleConnectedAccountPayoutEvent: vi.fn(),
  handleFundingChargeDisputeClosed: vi.fn(async () => ({ count: 0 })),
  handleFundingChargeDisputeCreated: mockHandleFundingChargeDisputeCreated,
  handleFundingChargeRefunded: vi.fn(async () => ({ count: 0 })),
  handleFundingPaymentIntentFailed: vi.fn(),
  handleFundingPaymentIntentSucceeded: vi.fn(),
  handlePayoutTransferEvent: vi.fn(),
  rearmIneligibleTransfersOnAccountReady: vi.fn(),
}));

const mockHandleEscrowDepositChargeDisputeCreated = vi.hoisted(() => vi.fn(async () => ({ matched: false })));
vi.mock("@/lib/escrow/deposits", () => ({
  handleEscrowDepositPaymentIntentProcessing: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentSucceeded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentFailed: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeRefunded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeDisputeCreated: mockHandleEscrowDepositChargeDisputeCreated,
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn(), markPortfolioPaidFree: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(async () => {}),
  }),
);
// charge.dispute.created is a Connect-lane event type (isStripeConnectEventType) —
// the route's dispatch runs it through the StripeEventLedger dedup BEFORE the
// switch statement below. Mock the whole module (not just the underlying
// prisma delegate) — simplest surface, and this dedup ledger is not what
// P0 #18 is about.
vi.mock("@/lib/stripe/event-ledger", () => ({
  insertStripeEventLedger: vi.fn(async () => ({ inserted: true, succeeded: false })),
  markStripeEventLedgerProcessed: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/stripe/webhook/route";

function makeReq(body: string): NextRequest {
  const headers = new Headers({ "stripe-signature": "sig" });
  return new NextRequest("https://example.com/api/stripe/webhook", { method: "POST", headers, body });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockPortfolioFindFirst.mockResolvedValue(null);
  mockHandleFundingChargeDisputeCreated.mockResolvedValue({ count: 0 });
});

describe("P0 #18b (M10): dispatch order — an escrow dispute match short-circuits the generic reversal alert", () => {
  it(
    "charge.dispute.created: funding handler misses (count 0), escrow handler MATCHES -> " +
      "the generic alertPlatformChargeReversal path (portfolio.findFirst) is NEVER reached",
    async () => {
      mockConstructEvent.mockReturnValue({
        id: "evt_dispute_escrow",
        type: "charge.dispute.created",
        livemode: false,
        data: {
          object: { id: "dp_1", charge: { id: "ch_1", payment_intent: "pi_escrow" } },
        },
      });
      mockHandleEscrowDepositChargeDisputeCreated.mockResolvedValue({ matched: true });

      const res = await POST(makeReq("{}"));

      expect(res.status).toBe(200);
      expect(mockHandleFundingChargeDisputeCreated).toHaveBeenCalledTimes(1);
      expect(mockHandleEscrowDepositChargeDisputeCreated).toHaveBeenCalledTimes(1);
      // The property under test: the generic platform-reversal fallback
      // (which starts by resolving a Portfolio via prisma.portfolio.findFirst)
      // was never reached because the escrow handler's matched:true broke
      // the dispatch before it.
      expect(mockPortfolioFindFirst).not.toHaveBeenCalled();
    },
  );

  it(
    "charge.dispute.created: funding AND escrow BOTH miss -> falls through to the generic " +
      "reversal path (portfolio.findFirst IS reached) — the negative control proving the " +
      "short-circuit above is real, not just 'never runs at all'",
    async () => {
      mockConstructEvent.mockReturnValue({
        id: "evt_dispute_plan",
        type: "charge.dispute.created",
        livemode: false,
        data: {
          object: { id: "dp_2", charge: { id: "ch_2", payment_intent: "pi_plan" } },
        },
      });
      mockHandleEscrowDepositChargeDisputeCreated.mockResolvedValue({ matched: false });

      const res = await POST(makeReq("{}"));

      expect(res.status).toBe(200);
      expect(mockHandleFundingChargeDisputeCreated).toHaveBeenCalledTimes(1);
      expect(mockHandleEscrowDepositChargeDisputeCreated).toHaveBeenCalledTimes(1);
      expect(mockPortfolioFindFirst).toHaveBeenCalledTimes(1);
    },
  );
});
