/**
 * Escrow epic (U4) — tests for lib/escrow/treasury.ts, Ripple's own
 * physical balance checks per rail.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockGetStripe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe", () => ({ getStripe: (...a: unknown[]) => mockGetStripe(...a) }));

const mockWiseGetBalances = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/payout/wise-client")>(
    "@/lib/payout/wise-client",
  );
  return {
    ...actual,
    wiseGetBalances: (...a: unknown[]) => mockWiseGetBalances(...a),
  };
});

const mockGetPlatformWiseCredentials = vi.hoisted(() => vi.fn());
const mockGetPlatformPayPalCredentials = vi.hoisted(() => vi.fn());
const mockGetPlatformPayPalMode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: (...a: unknown[]) => mockGetPlatformWiseCredentials(...a),
  getPlatformPayPalCredentials: (...a: unknown[]) => mockGetPlatformPayPalCredentials(...a),
  getPlatformPayPalMode: (...a: unknown[]) => mockGetPlatformPayPalMode(...a),
}));

import {
  checkPlatformStripeBalance,
  checkPlatformWiseBalance,
  checkPlatformPayPalBalance,
  checkPlatformCredentialModeCoherence,
} from "@/lib/escrow/treasury";

describe("checkPlatformStripeBalance", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ok:true when Ripple's USD available balance covers the requirement", async () => {
    mockGetStripe.mockReturnValue({
      balance: { retrieve: vi.fn().mockResolvedValue({ available: [{ amount: 50_000, currency: "usd" }] }) },
    });
    const result = await checkPlatformStripeBalance(10_000);
    expect(result).toEqual({ ok: true, availableCents: 50_000 });
  });

  it("SHORT when available is less than required — never sends", async () => {
    mockGetStripe.mockReturnValue({
      balance: { retrieve: vi.fn().mockResolvedValue({ available: [{ amount: 1_000, currency: "usd" }] }) },
    });
    const result = await checkPlatformStripeBalance(10_000);
    expect(result).toEqual({ ok: false, reason: "SHORT", availableCents: 1_000 });
  });

  it("treats a missing USD row as zero available (SHORT, not a crash)", async () => {
    mockGetStripe.mockReturnValue({
      balance: { retrieve: vi.fn().mockResolvedValue({ available: [{ amount: 5_000, currency: "eur" }] }) },
    });
    const result = await checkPlatformStripeBalance(1);
    expect(result).toEqual({ ok: false, reason: "SHORT", availableCents: 0 });
  });

  it("PROVIDER_ERROR (never throws) when the Stripe call itself fails", async () => {
    mockGetStripe.mockImplementation(() => {
      throw new Error("STRIPE_SECRET_KEY is not set");
    });
    const result = await checkPlatformStripeBalance(1_000);
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toBe("PROVIDER_ERROR");
  });
});

describe("checkPlatformWiseBalance", () => {
  beforeEach(() => vi.clearAllMocks());

  it("NOT_CONFIGURED when the platform Wise env vars are absent — clean HELD, never a crash", async () => {
    mockGetPlatformWiseCredentials.mockReturnValue({ configured: false });
    const result = await checkPlatformWiseBalance(1_000);
    expect(result).toEqual({ ok: false, reason: "NOT_CONFIGURED", availableCents: null });
    expect(mockWiseGetBalances).not.toHaveBeenCalled();
  });

  it("ok:true when Ripple's Wise USD balance covers the requirement, read via platform creds", async () => {
    mockGetPlatformWiseCredentials.mockReturnValue({
      configured: true,
      value: { apiToken: "platform-tok", profileId: 999 },
    });
    mockWiseGetBalances.mockResolvedValue([{ currency: "USD", amount: { value: 500, currency: "USD" } }]);
    const result = await checkPlatformWiseBalance(10_000);
    expect(result).toEqual({ ok: true, availableCents: 50_000 });
    expect(mockWiseGetBalances).toHaveBeenCalledWith("platform-tok", true, 999);
  });

  it("SHORT when Ripple's Wise balance is less than required", async () => {
    mockGetPlatformWiseCredentials.mockReturnValue({
      configured: true,
      value: { apiToken: "platform-tok", profileId: 999 },
    });
    mockWiseGetBalances.mockResolvedValue([{ currency: "USD", amount: { value: 1, currency: "USD" } }]);
    const result = await checkPlatformWiseBalance(10_000);
    expect(result).toEqual({ ok: false, reason: "SHORT", availableCents: 100 });
  });

  it("PROVIDER_ERROR when the balance read fails — fails closed, never guesses", async () => {
    mockGetPlatformWiseCredentials.mockReturnValue({
      configured: true,
      value: { apiToken: "platform-tok", profileId: 999 },
    });
    mockWiseGetBalances.mockResolvedValue(null);
    const result = await checkPlatformWiseBalance(1_000);
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toBe("PROVIDER_ERROR");
  });
});

describe("checkPlatformPayPalBalance", () => {
  beforeEach(() => vi.clearAllMocks());

  it("NOT_CONFIGURED when the platform PayPal env vars are absent", async () => {
    mockGetPlatformPayPalCredentials.mockReturnValue({ configured: false });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toEqual({ ok: false, reason: "NOT_CONFIGURED", availableCents: null });
  });

  it("UNVERIFIABLE when configured — documented v1 gap, fails closed rather than guessing", async () => {
    mockGetPlatformPayPalCredentials.mockReturnValue({
      configured: true,
      value: { clientId: "c", clientSecret: "s", mode: "live" },
    });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toEqual({ ok: false, reason: "UNVERIFIABLE", availableCents: null });
  });
});

describe("checkPlatformCredentialModeCoherence (H11/M16)", () => {
  const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    if (ORIGINAL_PAYMENT_MODE === undefined) delete process.env.PAYMENT_MODE;
    else process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
  });

  it("coherent when app is live and platform PayPal mode is live", () => {
    process.env.PAYMENT_MODE = "live";
    mockGetPlatformPayPalMode.mockReturnValue("live");
    expect(checkPlatformCredentialModeCoherence()).toEqual({ coherent: true });
  });

  it("coherent when app is sandbox and platform PayPal mode is sandbox", () => {
    process.env.PAYMENT_MODE = "sandbox";
    mockGetPlatformPayPalMode.mockReturnValue("sandbox");
    expect(checkPlatformCredentialModeCoherence()).toEqual({ coherent: true });
  });

  it("INCOHERENT when app is live but platform PayPal mode is still sandbox — the dangerous silent-misroute case", () => {
    process.env.PAYMENT_MODE = "live";
    mockGetPlatformPayPalMode.mockReturnValue("sandbox");
    expect(checkPlatformCredentialModeCoherence()).toEqual({
      coherent: false,
      rail: "PAYPAL",
      appMode: "live",
      platformMode: "sandbox",
    });
  });

  it("INCOHERENT when app is sandbox but platform PayPal mode is live", () => {
    process.env.PAYMENT_MODE = "sandbox";
    mockGetPlatformPayPalMode.mockReturnValue("live");
    expect(checkPlatformCredentialModeCoherence()).toEqual({
      coherent: false,
      rail: "PAYPAL",
      appMode: "sandbox",
      platformMode: "live",
    });
  });
});
