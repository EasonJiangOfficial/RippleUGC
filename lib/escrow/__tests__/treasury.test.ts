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

// Only the NETWORK call is mocked. `selectAvailableBalanceCents` and
// `decimalStringToCents` stay REAL, so these tests exercise the actual
// currency-selection and cents-conversion logic end to end through the
// treasury check rather than a restatement of it.
const mockPaypalGetBalances = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/payout/paypal-client")>(
    "@/lib/payout/paypal-client",
  );
  return {
    ...actual,
    paypalGetBalances: (...a: unknown[]) => mockPaypalGetBalances(...a),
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
  /** One `/v1/reporting/balances` row, in PayPal's documented nested shape. */
  function row(currency: string, available: string) {
    return {
      currency,
      available_balance: { currency_code: currency, value: available },
      total_balance: { currency_code: currency, value: "999999.99" },
      withheld_balance: { currency_code: currency, value: "0.00" },
    };
  }

  function configured(mode: "live" | "sandbox" = "live") {
    mockGetPlatformPayPalCredentials.mockReturnValue({
      configured: true,
      value: { clientId: "platform-cid", clientSecret: "platform-sec", mode },
    });
  }

  beforeEach(() => vi.clearAllMocks());

  it("NOT_CONFIGURED when the platform PayPal env vars are absent", async () => {
    mockGetPlatformPayPalCredentials.mockReturnValue({ configured: false });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toEqual({ ok: false, reason: "NOT_CONFIGURED", availableCents: null });
    expect(mockPaypalGetBalances).not.toHaveBeenCalled();
  });

  it("ok:true when Ripple's PayPal USD balance covers the requirement", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "500.00")] });
    const result = await checkPlatformPayPalBalance(10_000);
    expect(result).toEqual({ ok: true, availableCents: 50_000 });
  });

  it("reads through the PLATFORM credentials, mapping mode -> the live flag", async () => {
    configured("live");
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "1.00")] });
    await checkPlatformPayPalBalance(1);
    expect(mockPaypalGetBalances).toHaveBeenCalledWith("platform-cid", "platform-sec", true);
  });

  it("passes live=false when PLATFORM_PAYPAL_MODE is sandbox", async () => {
    configured("sandbox");
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "1.00")] });
    await checkPlatformPayPalBalance(1);
    expect(mockPaypalGetBalances).toHaveBeenCalledWith("platform-cid", "platform-sec", false);
  });

  it("selects USD out of a multi-currency balance response", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: true,
      balances: [row("EUR", "9000.00"), row("USD", "250.00"), row("GBP", "7000.00")],
    });
    const result = await checkPlatformPayPalBalance(10_000);
    expect(result).toEqual({ ok: true, availableCents: 25_000 });
  });

  it("converts decimal strings to cents EXACTLY (no float drift)", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "1234.56")] });
    expect(await checkPlatformPayPalBalance(1)).toEqual({ ok: true, availableCents: 123_456 });

    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "0.07")] });
    expect(await checkPlatformPayPalBalance(1)).toEqual({ ok: true, availableCents: 7 });

    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "0.1")] });
    expect(await checkPlatformPayPalBalance(1)).toEqual({ ok: true, availableCents: 10 });
  });

  it("SHORT when the real USD balance is less than required", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "1.00")] });
    const result = await checkPlatformPayPalBalance(10_000);
    expect(result).toEqual({ ok: false, reason: "SHORT", availableCents: 100 });
  });

  it("SHORT with 0 available — and says so — when PayPal holds NO USD balance", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("EUR", "9000.00")] });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toMatchObject({ ok: false, reason: "SHORT", availableCents: 0 });
    // Distinguished from a failed call (availableCents null) AND from a real
    // but small balance.
    expect((result as { error?: string }).error).toContain("no USD balance");
  });

  it("does NOT attach the no-USD note when a real USD balance is merely small", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({ ok: true, balances: [row("USD", "0.01")] });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toEqual({ ok: false, reason: "SHORT", availableCents: 1 });
  });

  it("UNVERIFIABLE (not PROVIDER_ERROR) when PayPal refuses the read for lack of permission", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: false,
      kind: "PERMISSION",
      error: 'PayPal refused the balance read (status 403: NOT_AUTHORIZED). Enable the "Transaction Search" feature…',
    });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toMatchObject({ ok: false, reason: "UNVERIFIABLE", availableCents: null });
    expect((result as { error?: string }).error).toContain("Transaction Search");
  });

  it("PROVIDER_ERROR when the credentials themselves are rejected", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: false,
      kind: "AUTH",
      error: "PayPal rejected the balance read credentials (status 401)",
    });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toMatchObject({ ok: false, reason: "PROVIDER_ERROR", availableCents: null });
  });

  it("PROVIDER_ERROR on a network timeout — fails closed, never guesses", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: false,
      kind: "NETWORK",
      error: "PayPal balance request timed out",
    });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toMatchObject({ ok: false, reason: "PROVIDER_ERROR", availableCents: null });
  });

  it("PROVIDER_ERROR on a 5xx/rate-limit", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: false,
      kind: "HTTP",
      error: "PayPal balance read failed (status 503)",
    });
    expect(await checkPlatformPayPalBalance(1_000)).toMatchObject({
      ok: false,
      reason: "PROVIDER_ERROR",
    });
  });

  it("PROVIDER_ERROR on a malformed response body", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: false,
      kind: "MALFORMED",
      error: "PayPal balance response did not contain a `balances` array",
    });
    expect(await checkPlatformPayPalBalance(1_000)).toMatchObject({
      ok: false,
      reason: "PROVIDER_ERROR",
    });
  });

  it("PROVIDER_ERROR (never 0, never ok) when the USD amount is unparseable", async () => {
    configured();
    mockPaypalGetBalances.mockResolvedValue({
      ok: true,
      balances: [
        { currency: "USD", available_balance: { currency_code: "USD", value: "not-a-number" } },
      ],
    });
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toMatchObject({ ok: false, reason: "PROVIDER_ERROR", availableCents: null });
  });

  it("PROVIDER_ERROR (never throws) when the balance client itself throws", async () => {
    configured();
    mockPaypalGetBalances.mockRejectedValue(new Error("boom"));
    const result = await checkPlatformPayPalBalance(1_000);
    expect(result).toMatchObject({ ok: false, reason: "PROVIDER_ERROR", availableCents: null });
    expect((result as { error?: string }).error).toBe("boom");
  });

  it("PROVIDER_ERROR for an invalid requiredCents, before any network call", async () => {
    configured();
    const result = await checkPlatformPayPalBalance(-1);
    expect(result).toMatchObject({ ok: false, reason: "PROVIDER_ERROR" });
    expect(mockPaypalGetBalances).not.toHaveBeenCalled();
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
