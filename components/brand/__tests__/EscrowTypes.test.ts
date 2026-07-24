/**
 * Pure money-formatting + rule helpers for the Escrow Balance UI (U5).
 */
import { describe, it, expect } from "vitest";
import {
  ESCROW_ENTRY_TYPE_LABEL,
  formatCents,
  formatSignedCents,
  minimumDepositCents,
  type EscrowEntryType,
} from "@/components/brand/EscrowTypes";

describe("formatCents", () => {
  it("formats whole dollars", () => {
    expect(formatCents(500000)).toBe("$5,000.00");
  });

  it("formats zero", () => {
    expect(formatCents(0)).toBe("$0.00");
  });

  it("formats fractional cents correctly (no float drift)", () => {
    expect(formatCents(1)).toBe("$0.01");
    expect(formatCents(199)).toBe("$1.99");
  });

  it("respects a non-USD currency code", () => {
    expect(formatCents(1000, "EUR")).toBe("€10.00");
  });
});

describe("formatSignedCents", () => {
  it("prefixes a credit with +", () => {
    expect(formatSignedCents(500000)).toBe("+$5,000.00");
  });

  it("prefixes a debit with -", () => {
    expect(formatSignedCents(-4000)).toBe("-$40.00");
  });

  it("has no sign prefix for exactly zero", () => {
    expect(formatSignedCents(0)).toBe("$0.00");
  });
});

describe("minimumDepositCents", () => {
  it("floors at $50 when no cycle estimate is known", () => {
    expect(minimumDepositCents()).toBe(5000);
    expect(minimumDepositCents(0)).toBe(5000);
  });

  it("floors at $50 when the estimate is below it", () => {
    expect(minimumDepositCents(1000)).toBe(5000);
  });

  it("uses the cycle estimate when it exceeds $50 (spec D6)", () => {
    expect(minimumDepositCents(180000)).toBe(180000);
  });
});

describe("ESCROW_ENTRY_TYPE_LABEL", () => {
  it("has a human label for every ledger entry type", () => {
    const types: EscrowEntryType[] = [
      "DEPOSIT",
      "DEPOSIT_FEE",
      "PAYOUT",
      "PAYOUT_FEE",
      "REFUND_TO_BRAND",
      "ADJUSTMENT",
    ];
    for (const t of types) {
      expect(ESCROW_ENTRY_TYPE_LABEL[t]).toBeTruthy();
      expect(typeof ESCROW_ENTRY_TYPE_LABEL[t]).toBe("string");
    }
  });
});
