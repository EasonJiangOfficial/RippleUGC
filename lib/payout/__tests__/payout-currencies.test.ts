/**
 * The save-time payout-currency table (`lib/payout/payout-currencies.ts`).
 *
 * Pure data + pure functions — nothing here touches Wise, prisma, or crypto.
 * The properties that actually matter are the SAFETY ones: the table must be
 * able to narrow what a creator can save and must never be reachable from the
 * send path, so a stale entry can only ever under-offer, never mis-send.
 */
import { describe, it, expect } from "vitest";
import {
  AVAILABLE_PAYOUT_CURRENCIES,
  BANK_DETAIL_PAYOUT_CURRENCIES,
  DEFAULT_PAYOUT_CURRENCY,
  PAYOUT_CURRENCIES,
  classifyPayoutCurrency,
  isBlankPayoutCurrency,
  payoutCurrencyOption,
} from "@/lib/payout/payout-currencies";

describe("the table itself", () => {
  it("defaults to USD, and USD is offered as available", () => {
    expect(DEFAULT_PAYOUT_CURRENCY).toBe("USD");
    const usd = payoutCurrencyOption("USD");
    expect(usd?.support).toBe("AVAILABLE");
  });

  it("has no duplicate codes and every code is uppercase ISO-4217 alpha-3", () => {
    const codes = PAYOUT_CURRENCIES.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[A-Z]{3}$/);
  });

  it("every NEEDS_BANK_DETAILS entry names the detail we don't collect", () => {
    // The refusal message interpolates `requires`; an entry without one would
    // produce "that currency needs undefined", which is worse than useless.
    expect(BANK_DETAIL_PAYOUT_CURRENCIES.length).toBeGreaterThan(0);
    for (const c of BANK_DETAIL_PAYOUT_CURRENCIES) {
      expect(c.requires, `${c.code} has no 'requires'`).toBeTruthy();
    }
  });

  it("the two derived lists partition the table exactly", () => {
    expect(
      AVAILABLE_PAYOUT_CURRENCIES.length + BANK_DETAIL_PAYOUT_CURRENCIES.length,
    ).toBe(PAYOUT_CURRENCIES.length);
    for (const c of AVAILABLE_PAYOUT_CURRENCIES) {
      expect(c.support).toBe("AVAILABLE");
    }
  });

  it("classifies the corridors #1040 verified need bank details we never collect", () => {
    // GBP = sort code, INR = IFSC, the rest = IBAN. If any of these ever became
    // AVAILABLE we would let a creator save a currency that cannot be paid to an
    // email recipient, and they'd only find out via a failed payout.
    for (const code of [
      "EUR",
      "GBP",
      "CHF",
      "SEK",
      "NOK",
      "DKK",
      "PLN",
      "RON",
      "BGN",
      "INR",
    ]) {
      expect(payoutCurrencyOption(code)?.support, code).toBe(
        "NEEDS_BANK_DETAILS",
      );
    }
  });
});

describe("classifyPayoutCurrency", () => {
  it("accepts a listed currency and returns the canonical uppercase code", () => {
    expect(classifyPayoutCurrency("PHP")).toEqual({ ok: true, code: "PHP" });
  });

  it("normalizes case and surrounding whitespace so one currency has one spelling", () => {
    expect(classifyPayoutCurrency("  php  ")).toEqual({ ok: true, code: "PHP" });
    expect(classifyPayoutCurrency("jPy")).toEqual({ ok: true, code: "JPY" });
  });

  it("refuses a bank-details currency with a message that says WHY and what to do", () => {
    const verdict = classifyPayoutCurrency("EUR");
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error("unreachable");
    expect(verdict.reason).toBe("needs_bank_details");
    // Actionable, not just "unsupported": names the missing detail AND the way out.
    expect(verdict.message).toContain("an IBAN");
    expect(verdict.message).toContain("US Dollar");
  });

  it("names the RIGHT missing detail per corridor (not a generic blurb)", () => {
    const gbp = classifyPayoutCurrency("GBP");
    const inr = classifyPayoutCurrency("INR");
    if (gbp.ok || inr.ok) throw new Error("expected refusals");
    expect(gbp.message).toContain("sort code");
    expect(inr.message).toContain("IFSC");
  });

  it("refuses a well-formed code that is not in the table at all", () => {
    // ISO-4217 real, but we've never validated the corridor — storing it would
    // just defer the failure to payout time.
    const verdict = classifyPayoutCurrency("ISK");
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error("unreachable");
    expect(verdict.reason).toBe("unsupported");
    expect(verdict.message).toContain("ISK");
  });

  it("refuses malformed input without pretending it might be a currency", () => {
    for (const bad of ["US", "USDD", "12A", "", "  ", "$", 42, null, undefined, {}]) {
      const verdict = classifyPayoutCurrency(bad);
      expect(verdict.ok, JSON.stringify(bad)).toBe(false);
      if (verdict.ok) throw new Error("unreachable");
      expect(verdict.reason).toBe("malformed");
    }
  });

  it("accepts USD explicitly — the default is a valid choice, not a rejection", () => {
    expect(classifyPayoutCurrency("USD")).toEqual({ ok: true, code: "USD" });
  });
});

describe("isBlankPayoutCurrency", () => {
  it("treats absent/blank as 'no preference' — the state every existing creator is in", () => {
    for (const blank of [undefined, null, "", "   "]) {
      expect(isBlankPayoutCurrency(blank), JSON.stringify(blank)).toBe(true);
    }
  });

  it("does not treat a real choice as blank", () => {
    expect(isBlankPayoutCurrency("USD")).toBe(false);
    expect(isBlankPayoutCurrency("EUR")).toBe(false);
  });
});
