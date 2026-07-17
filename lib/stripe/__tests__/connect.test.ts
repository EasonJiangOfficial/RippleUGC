/**
 * Tests for lib/stripe/connect.ts — the Stripe Connect primitives + pure
 * helpers behind STRIPE_CONNECT_ENABLED.
 *
 * Pins the safety-critical bits: the onboarding status derivation (READY only
 * when payouts_enabled AND transfers active), the per-cycle idempotency keys
 * that make double-pay impossible, the flag gate, and the correct Stripe call
 * shapes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// The Connect kill-switch now lives in the DB (SiteSettings.stripeConnectEnabled),
// read FRESH via getStripeConnectEnabled. Mock it ON by default so the Stripe
// wrappers are callable; the gate test flips it OFF.
const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

const mockStripe = vi.hoisted(() => ({
  accounts: { create: vi.fn(), retrieve: vi.fn() },
  accountLinks: { create: vi.fn() },
  transfers: { create: vi.fn() },
}));
vi.mock("@/lib/stripe", () => ({ getStripe: () => mockStripe }));

import {
  deriveConnectStatus,
  canReceiveTransfer,
  transferIdempotencyKey,
  fundingIdempotencyKey,
  cycleTransferGroup,
  createExpressAccount,
  createAccountLink,
  getAccountState,
  createTransfer,
} from "@/lib/stripe/connect";

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── deriveConnectStatus ────────────────────────────────────────────────────

describe("deriveConnectStatus", () => {
  it("READY only when payouts_enabled AND transfers active", () => {
    const s = deriveConnectStatus({
      payouts_enabled: true,
      details_submitted: true,
      capabilities: { transfers: "active" },
    });
    expect(s.status).toBe("ready");
    expect(canReceiveTransfer(s)).toBe(true);
  });

  it("payouts_enabled WITHOUT active transfers is NOT ready (no premature transfer)", () => {
    const s = deriveConnectStatus({
      payouts_enabled: true,
      details_submitted: true,
      capabilities: { transfers: "pending" },
    });
    expect(s.status).not.toBe("ready");
    expect(canReceiveTransfer(s)).toBe(false);
  });

  it("a disabled_reason wins → RESTRICTED even if other fields look complete", () => {
    const s = deriveConnectStatus({
      payouts_enabled: false,
      details_submitted: true,
      capabilities: { transfers: "inactive" },
      requirements: { disabled_reason: "requirements.past_due" },
    });
    expect(s.status).toBe("restricted");
    expect(s.disabledReason).toBe("requirements.past_due");
  });

  it("details submitted but still verifying → PENDING", () => {
    const s = deriveConnectStatus({
      payouts_enabled: false,
      details_submitted: true,
      capabilities: { transfers: "pending" },
    });
    expect(s.status).toBe("pending");
  });

  it("nothing submitted → NOT_STARTED", () => {
    expect(deriveConnectStatus({}).status).toBe("not_started");
  });
});

// ─── idempotency keys ───────────────────────────────────────────────────────

describe("idempotency keying (double-pay protection)", () => {
  it("transfer key is stable + unique per (cycle, creator)", () => {
    expect(transferIdempotencyKey("cyc1", "u1")).toBe("payout:cyc1:u1");
    expect(transferIdempotencyKey("cyc1", "u1")).toBe(
      transferIdempotencyKey("cyc1", "u1"),
    );
    expect(transferIdempotencyKey("cyc1", "u1")).not.toBe(
      transferIdempotencyKey("cyc1", "u2"),
    );
    expect(transferIdempotencyKey("cyc1", "u1")).not.toBe(
      transferIdempotencyKey("cyc2", "u1"),
    );
  });

  it("funding key is per-cycle; transfer group groups the cycle", () => {
    expect(fundingIdempotencyKey("cyc1")).toBe("funding:cyc1");
    expect(cycleTransferGroup("cyc1")).toBe("paycycle_cyc1");
  });
});

// ─── Stripe call shapes ─────────────────────────────────────────────────────

describe("createExpressAccount", () => {
  it("creates an express account requesting the transfers capability", async () => {
    mockStripe.accounts.create.mockResolvedValue({ id: "acct_1" });
    await createExpressAccount({ email: "c@example.com", metadata: { userId: "u1" } });
    expect(mockStripe.accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "express",
        country: "US",
        email: "c@example.com",
        capabilities: { transfers: { requested: true } },
        metadata: { userId: "u1" },
      }),
    );
  });

  it("threads a non-US country (CA) into the account, with the SAME call shape", async () => {
    mockStripe.accounts.create.mockResolvedValue({ id: "acct_ca" });
    await createExpressAccount({ email: "c@example.com", country: "CA" });
    const params = mockStripe.accounts.create.mock.calls[0][0];
    expect(params).toEqual(
      expect.objectContaining({
        type: "express",
        country: "CA",
        capabilities: { transfers: { requested: true } },
      }),
    );
    // Cross-border payouts use the DEFAULT service agreement — the non-US call
    // must NOT set service_agreement="recipient" (that's the Global Payouts path).
    expect(params).not.toHaveProperty("tos_acceptance");
    expect(JSON.stringify(params)).not.toContain("recipient");
  });

  it("defense-in-depth: throws on an unsupported country and calls no Stripe", async () => {
    // The param is typed SupportedPayoutCountry; a JS caller / `as` cast could
    // still smuggle a bad code past the route — the runtime guard must catch it.
    await expect(
      createExpressAccount({ country: "XX" as never }),
    ).rejects.toThrow(/Unsupported payout country/);
    await expect(
      createExpressAccount({ country: "IN" as never }),
    ).rejects.toThrow(/Unsupported payout country/);
    expect(mockStripe.accounts.create).not.toHaveBeenCalled();
  });
});

describe("createAccountLink", () => {
  it("builds a single-use onboarding link with refresh/return urls", async () => {
    mockStripe.accountLinks.create.mockResolvedValue({ url: "https://connect/x" });
    await createAccountLink("acct_1", {
      refreshUrl: "https://app/reauth",
      returnUrl: "https://app/return",
    });
    expect(mockStripe.accountLinks.create).toHaveBeenCalledWith({
      account: "acct_1",
      refresh_url: "https://app/reauth",
      return_url: "https://app/return",
      type: "account_onboarding",
    });
  });
});

describe("getAccountState", () => {
  it("retrieves + derives status from the live account", async () => {
    mockStripe.accounts.retrieve.mockResolvedValue({
      payouts_enabled: true,
      details_submitted: true,
      capabilities: { transfers: "active" },
    });
    const s = await getAccountState("acct_1");
    expect(mockStripe.accounts.retrieve).toHaveBeenCalledWith("acct_1");
    expect(s.status).toBe("ready");
  });
});

describe("createTransfer", () => {
  it("transfers in USD to the destination with the idempotency key", async () => {
    mockStripe.transfers.create.mockResolvedValue({ id: "tr_1" });
    await createTransfer({
      amountCents: 5000,
      destinationAccountId: "acct_1",
      idempotencyKey: "payout:cyc1:u1",
      transferGroup: "paycycle_cyc1",
    });
    expect(mockStripe.transfers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 5000,
        currency: "usd",
        destination: "acct_1",
        transfer_group: "paycycle_cyc1",
      }),
      { idempotencyKey: "payout:cyc1:u1" },
    );
  });

  it("rejects a non-positive / non-integer amount (no zero/negative transfers)", async () => {
    await expect(
      createTransfer({
        amountCents: 0,
        destinationAccountId: "acct_1",
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/Invalid transfer amount/);
    await expect(
      createTransfer({
        amountCents: 12.5,
        destinationAccountId: "acct_1",
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/Invalid transfer amount/);
    expect(mockStripe.transfers.create).not.toHaveBeenCalled();
  });
});

// ─── flag gate ──────────────────────────────────────────────────────────────

describe("stripeConnectEnabled gate", () => {
  it("the Stripe wrappers throw when the toggle is OFF", async () => {
    mockGetStripeConnectEnabled.mockResolvedValue(false);
    await expect(createExpressAccount({})).rejects.toThrow(/disabled/i);
    await expect(
      createTransfer({
        amountCents: 100,
        destinationAccountId: "acct_1",
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/disabled/i);
    // Pure helpers stay usable regardless of the toggle.
    expect(transferIdempotencyKey("c", "u")).toBe("payout:c:u");
    mockGetStripeConnectEnabled.mockResolvedValue(true); // restore
  });
});
