/**
 * Cross-cutting tests for the payment-mode sandbox gate.
 * Verifies that getPayPalBaseUrl and getWiseBaseUrl both respect the
 * PAYMENT_MODE env var correctly — sandbox wins unless BOTH the brand's
 * `live` flag AND PAYMENT_MODE=live indicate live. This double-gate
 * prevents live money movement from a misconfigured staging env.
 */
import { describe, it, expect, afterEach, vi } from "vitest";

import { getPayPalBaseUrl } from "@/lib/payout/paypal-client";
import { getWiseBaseUrl } from "@/lib/payout/wise-client";

const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
});

describe("payment-mode sandbox gate: PayPal", () => {
  it("live=false, PAYMENT_MODE=sandbox → sandbox", () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(getPayPalBaseUrl(false)).toBe("https://api-m.sandbox.paypal.com");
  });

  it("live=true, PAYMENT_MODE=sandbox → sandbox (gated)", () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(getPayPalBaseUrl(true)).toBe("https://api-m.sandbox.paypal.com");
  });

  it("live=false, PAYMENT_MODE=live → sandbox (brand not live)", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    expect(getPayPalBaseUrl(false)).toBe("https://api-m.sandbox.paypal.com");
  });

  it("live=true, PAYMENT_MODE=live → live (both gates open)", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    expect(getPayPalBaseUrl(true)).toBe("https://api-m.paypal.com");
  });

  it("PAYMENT_MODE unset → sandbox", () => {
    vi.stubEnv("PAYMENT_MODE", "");
    expect(getPayPalBaseUrl(true)).toBe("https://api-m.sandbox.paypal.com");
  });

  it("PAYMENT_MODE=LIVE (case-sensitive) → still sandbox", () => {
    vi.stubEnv("PAYMENT_MODE", "LIVE");
    expect(getPayPalBaseUrl(true)).toBe("https://api-m.sandbox.paypal.com");
  });
});

describe("payment-mode sandbox gate: Wise", () => {
  it("live=false, PAYMENT_MODE=sandbox → sandbox", () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(getWiseBaseUrl(false)).toBe("https://api.sandbox.transferwise.tech");
  });

  it("live=true, PAYMENT_MODE=sandbox → sandbox (gated)", () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(getWiseBaseUrl(true)).toBe("https://api.sandbox.transferwise.tech");
  });

  it("live=false, PAYMENT_MODE=live → sandbox (brand not live)", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    expect(getWiseBaseUrl(false)).toBe("https://api.sandbox.transferwise.tech");
  });

  it("live=true, PAYMENT_MODE=live → live (both gates open)", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    expect(getWiseBaseUrl(true)).toBe("https://api.wise.com");
  });

  it("PAYMENT_MODE unset → sandbox", () => {
    vi.stubEnv("PAYMENT_MODE", "");
    expect(getWiseBaseUrl(true)).toBe("https://api.sandbox.transferwise.tech");
  });

  it("PAYMENT_MODE=LIVE (case-sensitive) → still sandbox", () => {
    vi.stubEnv("PAYMENT_MODE", "LIVE");
    expect(getWiseBaseUrl(true)).toBe("https://api.sandbox.transferwise.tech");
  });
});
