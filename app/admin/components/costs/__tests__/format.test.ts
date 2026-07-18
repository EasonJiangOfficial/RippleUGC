import { describe, it, expect } from "vitest";
import { formatCents, formatBytes, formatQuantity, formatMonthLabel, isBeforeCoverage } from "@/app/admin/components/costs/format";

describe("formatCents", () => {
  it("formats a positive cent amount as dollars", () => {
    expect(formatCents(6900)).toBe("$69.00");
  });
  it("formats zero", () => {
    expect(formatCents(0)).toBe("$0.00");
  });
  it("formats a negative amount with a leading minus (loss)", () => {
    expect(formatCents(-2150)).toBe("-$21.50");
  });
  it("formats a sub-dollar amount", () => {
    expect(formatCents(5)).toBe("$0.05");
  });
});

describe("formatBytes", () => {
  it("formats 0 bytes", () => {
    expect(formatBytes("0")).toBe("0 B");
  });
  it("formats a mid-size GB value", () => {
    expect(formatBytes(String(2 * 1024 ** 3))).toBe("2.0 GB");
  });
  it("formats a huge (>2^53) byte string without throwing", () => {
    expect(() => formatBytes("9007199254740993000")).not.toThrow();
  });
  it("a malformed byte string returns a safe fallback, never throws", () => {
    expect(formatBytes("not-a-number")).toBe("—");
  });
  it("a negative byte string returns 0 B rather than a negative size", () => {
    expect(formatBytes("-5")).toBe("0 B");
  });
});

describe("formatQuantity", () => {
  it("adds thousands separators", () => {
    expect(formatQuantity("1234567")).toBe("1,234,567");
  });
  it("a malformed quantity string falls back to the raw string, never throws", () => {
    expect(formatQuantity("abc")).toBe("abc");
  });
  it("formats a BigInt-scale quantity string exactly (no precision loss)", () => {
    expect(formatQuantity("9007199254740993")).toBe("9,007,199,254,740,993");
  });
});

describe("formatMonthLabel", () => {
  it("formats YYYY-MM as a readable month/year", () => {
    expect(formatMonthLabel("2026-07")).toBe("July 2026");
  });
  it("falls back to the raw string on a malformed month", () => {
    expect(formatMonthLabel("not-a-month")).toBe("not-a-month");
  });
});

describe("isBeforeCoverage", () => {
  it("true when the selected month is strictly before the coverage month", () => {
    expect(isBeforeCoverage("2026-06", "2026-07-17")).toBe(true);
  });
  it("false for the coverage month itself", () => {
    expect(isBeforeCoverage("2026-07", "2026-07-17")).toBe(false);
  });
  it("false for a month after coverage starts", () => {
    expect(isBeforeCoverage("2026-08", "2026-07-17")).toBe(false);
  });
});
