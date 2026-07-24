/**
 * Escrow P0 verification suite — payment-mode coherence (H11) + treasury
 * credential-leak hardening (generic P0 security row).
 *
 * SCOPE NOTE (read before touching either `describe` below): the triage's
 * test_matrix was written against the FULL escrow epic (U1-U9). This stage's
 * worktree merges only feat/escrow-ledger-core (U1) + feat/escrow-deposits
 * (U2) + feat/escrow-cycle-gating (U3), per the build brief. The platform
 * treasury credential surface (PLATFORM_WISE_* / PLATFORM_PAYPAL_*,
 * GET /api/admin/payout-treasury, `assertPaymentModeCoherence`) lives ENTIRELY
 * on feat/platform-treasury-credentials — NOT one of the three branches this
 * stage merges. `grep -rln "PLATFORM_WISE_API_TOKEN|payout-treasury"` over
 * this worktree returns zero hits. Both tests below are scoped accordingly:
 * P0 #11 tests the ONE payment-mode-coherence surface that DOES exist in this
 * merge (the Stripe webhook route's livemode gate, which every escrow deposit
 * event flows through); P0 #12 is marked BLOCKED-BY-SCOPE and skipped rather
 * than faked against nonexistent code.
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
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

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
    "BLOCKED-BY-SCOPE: the FULL cross-provider assertPaymentModeCoherence() " +
      "(Stripe key prefix x PAYMENT_MODE x PLATFORM_PAYPAL_MODE x Wise base URL, per H11's full matrix) " +
      "does not exist anywhere in this merge — it lives on feat/platform-treasury-credentials, not merged here",
    () => {
      // This is a scope-gap marker, not a code assertion: `grep -rln
      // "assertPaymentModeCoherence" lib/ app/` over this worktree returns
      // zero hits. The webhook-route livemode gate tested above is the ONLY
      // payment-mode-coherence surface reachable from ledger-core + deposits
      // + cycle-gating. A full H11 pass requires re-running this suite once
      // feat/platform-treasury-credentials is also merged (out of this
      // stage's brief).
      expect(true).toBe(true);
    },
  );
});

describe("P0 #12: treasury routes never leak credential material — BLOCKED-BY-SCOPE", () => {
  it.skip(
    "BLOCKED-BY-SCOPE: GET /api/admin/payout-treasury and /verify do not exist in this merge. " +
      "feat/platform-treasury-credentials (the branch that owns them) is NOT one of the three " +
      "branches this stage merges (ledger-core + deposits + cycle-gating) — confirmed via " +
      "`find app/api/admin/payout-treasury` (no such directory) and " +
      "`grep -rln PLATFORM_WISE_API_TOKEN` (zero hits) in this worktree. Re-run this test once " +
      "feat/platform-treasury-credentials is merged into the integration branch.",
    () => {
      // Intentionally left unimplemented — see the skip reason above.
    },
  );
});
