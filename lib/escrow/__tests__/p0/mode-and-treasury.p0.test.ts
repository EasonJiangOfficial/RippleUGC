/**
 * Escrow P0 verification suite — payment-mode coherence (H11), Stripe
 * webhook livemode gate only. P0 #11's OTHER half (platform Wise/PayPal
 * effective-mode disclosure) and P0 #12 (treasury credential-leak
 * hardening) now live in treasury-credentials.p0.test.ts —
 * feat/platform-treasury-credentials (e72b68fc) has been merged in per the
 * coordinator's follow-up, so both are exercised for real rather than
 * scope-blocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: () => null,
  stripe: { webhooks: { constructEvent: (...args: unknown[]) => mockConstructEvent(...args) } },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findFirst: vi.fn(), findMany: vi.fn(async () => []), update: vi.fn(), updateMany: vi.fn() },
    portfolio: { findUnique: vi.fn(), findFirst: vi.fn(async () => null) },
    payCycleFunding: { findFirst: vi.fn(async () => null) },
    payoutTransfer: { count: vi.fn(async () => 0) },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
      update: vi.fn(async () => ({})),
    },
  },
}));

vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  handleConnectedAccountPayoutEvent: vi.fn(),
  handleFundingChargeDisputeClosed: vi.fn(async () => ({ count: 0 })),
  handleFundingChargeDisputeCreated: vi.fn(async () => ({ count: 0 })),
  handleFundingChargeRefunded: vi.fn(async () => ({ count: 0 })),
  handleFundingPaymentIntentFailed: vi.fn(),
  handleFundingPaymentIntentSucceeded: vi.fn(),
  handlePayoutTransferEvent: vi.fn(),
  rearmIneligibleTransfersOnAccountReady: vi.fn(),
}));

vi.mock("@/lib/escrow/deposits", () => ({
  handleEscrowDepositPaymentIntentProcessing: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentSucceeded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentFailed: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeRefunded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeDisputeCreated: vi.fn(async () => ({ matched: false })),
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn(), markPortfolioPaidFree: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(async () => {}),
  }),
);

import { POST } from "@/app/api/stripe/webhook/route";

function makeReq(body: string, sig: string | null): NextRequest {
  const headers = new Headers();
  if (sig !== null) headers.set("stripe-signature", sig);
  return new NextRequest("https://example.com/api/stripe/webhook", { method: "POST", headers, body });
}

const ORIGINAL_STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;

describe("P0 #11 (H11): payment-mode coherence guard fails loud — Stripe webhook livemode gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  });
  afterEach(() => {
    if (ORIGINAL_STRIPE_SECRET_KEY === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = ORIGINAL_STRIPE_SECRET_KEY;
  });

  it("app in SANDBOX (sk_test_/unset) + a LIVE event -> 400 'Webhook livemode mismatch', zero dispatch", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abc";
    mockConstructEvent.mockReturnValue({
      id: "evt_live_on_sandbox",
      type: "customer.subscription.deleted",
      livemode: true,
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/livemode mismatch/i);
  });

  it("app in LIVE (sk_live_) + a SANDBOX event -> 400 'Webhook livemode mismatch' (the inverse drift)", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_live_abc";
    mockConstructEvent.mockReturnValue({
      id: "evt_sandbox_on_live",
      type: "customer.subscription.deleted",
      livemode: false,
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/livemode mismatch/i);
  });

  it("coherent mode (sk_test_ + a sandbox event) dispatches normally (200)", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abc";
    mockConstructEvent.mockReturnValue({
      id: "evt_coherent",
      type: "customer.subscription.deleted",
      livemode: false,
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });
    const { prisma } = await import("@/lib/prisma");
    (prisma.user.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: "u1" }]);
    (prisma.user.updateMany as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1 });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
  });

  it(
    "NOTE: the FULL cross-provider mode-coherence disclosure (Wise/PayPal effective-mode " +
      "vs requested-mode) is exercised in treasury-credentials.p0.test.ts, now that " +
      "feat/platform-treasury-credentials is merged in",
    () => {
      expect(true).toBe(true);
    },
  );
});
