import { describe, it, expect } from "vitest";
import { formatNumber, formatCurrency } from "@/lib/format";

describe("formatNumber", () => {
  it("abbreviates millions and thousands to 1 decimal", () => {
    expect(formatNumber(2_500_000)).toBe("2.5M");
    expect(formatNumber(1_000_000)).toBe("1.0M");
    expect(formatNumber(12_300)).toBe("12.3K");
    expect(formatNumber(1_000)).toBe("1.0K");
  });

  it("leaves sub-thousand values as-is", () => {
    expect(formatNumber(0)).toBe("0");
    expect(formatNumber(999)).toBe("999");
  });
});

describe("formatCurrency", () => {
  it("renders a $-prefixed, comma-grouped, no-decimal amount", () => {
    expect(formatCurrency(0)).toBe("$0");
    expect(formatCurrency(1234)).toBe("$1,234");
    expect(formatCurrency(1_250_000)).toBe("$1,250,000");
  });

  it("rounds to whole dollars", () => {
    expect(formatCurrency(1234.56)).toBe("$1,235");
  });
});
