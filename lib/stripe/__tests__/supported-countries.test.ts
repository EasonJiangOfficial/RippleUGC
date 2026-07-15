/**
 * Tests for the cross-border payout country allowlist. This is the boundary that
 * decides which countries a creator may open a Stripe Express payout account in;
 * a wrong `true` here would let an unsupported country reach Stripe, and a wrong
 * `false` would lock out a documented region (e.g. Canada — the owner's case).
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_PAYOUT_COUNTRY,
  isSupportedPayoutCountry,
  SUPPORTED_PAYOUT_COUNTRIES,
  SUPPORTED_PAYOUT_COUNTRY_OPTIONS,
} from "@/lib/stripe/supported-countries";

describe("isSupportedPayoutCountry", () => {
  it("accepts the owner's core cross-border cases (US, CA) and other documented regions", () => {
    expect(isSupportedPayoutCountry("US")).toBe(true);
    expect(isSupportedPayoutCountry("CA")).toBe(true); // the owner's Canada case
    expect(isSupportedPayoutCountry("GB")).toBe(true);
    expect(isSupportedPayoutCountry("CH")).toBe(true);
    expect(isSupportedPayoutCountry("DE")).toBe(true); // EEA
    expect(isSupportedPayoutCountry("NO")).toBe(true); // EEA non-EU
  });

  it("rejects countries OUTSIDE the cross-border-payout regions", () => {
    // These are Global-Payouts (recipient service agreement) destinations, NOT
    // cross-border-payout destinations — they must be rejected by this allowlist.
    expect(isSupportedPayoutCountry("IN")).toBe(false); // India
    expect(isSupportedPayoutCountry("BR")).toBe(false); // Brazil
    expect(isSupportedPayoutCountry("NG")).toBe(false); // Nigeria
    expect(isSupportedPayoutCountry("AU")).toBe(false); // Australia (not in the region set)
    expect(isSupportedPayoutCountry("JP")).toBe(false);
  });

  it("is strict: rejects lowercase, unknown, empty, and non-string inputs", () => {
    expect(isSupportedPayoutCountry("ca")).toBe(false); // must be normalized upstream
    expect(isSupportedPayoutCountry("us")).toBe(false);
    expect(isSupportedPayoutCountry("XX")).toBe(false);
    expect(isSupportedPayoutCountry("ZZ")).toBe(false);
    expect(isSupportedPayoutCountry("")).toBe(false);
    expect(isSupportedPayoutCountry("USA")).toBe(false);
    expect(isSupportedPayoutCountry("United States")).toBe(false);
    expect(isSupportedPayoutCountry(undefined)).toBe(false);
    expect(isSupportedPayoutCountry(null)).toBe(false);
    expect(isSupportedPayoutCountry(42)).toBe(false);
    // Prototype keys must not sneak through the hasOwnProperty check.
    expect(isSupportedPayoutCountry("toString")).toBe(false);
    expect(isSupportedPayoutCountry("constructor")).toBe(false);
    expect(isSupportedPayoutCountry("__proto__")).toBe(false);
  });
});

describe("SUPPORTED_PAYOUT_COUNTRY_OPTIONS", () => {
  it("puts the default (US) first, then the rest alphabetically by name", () => {
    expect(SUPPORTED_PAYOUT_COUNTRY_OPTIONS[0]).toEqual({
      code: "US",
      name: "United States",
    });
    const rest = SUPPORTED_PAYOUT_COUNTRY_OPTIONS.slice(1).map((o) => o.name);
    const sorted = [...rest].sort((a, b) => a.localeCompare(b));
    expect(rest).toEqual(sorted);
  });

  it("covers exactly the allowlist map with no drift", () => {
    const optionCodes = SUPPORTED_PAYOUT_COUNTRY_OPTIONS.map((o) => o.code).sort();
    const mapCodes = Object.keys(SUPPORTED_PAYOUT_COUNTRIES).sort();
    expect(optionCodes).toEqual(mapCodes);
    // Every option is itself a supported country.
    for (const o of SUPPORTED_PAYOUT_COUNTRY_OPTIONS) {
      expect(isSupportedPayoutCountry(o.code)).toBe(true);
    }
  });

  it("has no duplicate codes", () => {
    const codes = SUPPORTED_PAYOUT_COUNTRY_OPTIONS.map((o) => o.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe("DEFAULT_PAYOUT_COUNTRY", () => {
  it("is US and is itself supported (regression: existing creators stay valid)", () => {
    expect(DEFAULT_PAYOUT_COUNTRY).toBe("US");
    expect(isSupportedPayoutCountry(DEFAULT_PAYOUT_COUNTRY)).toBe(true);
  });
});
