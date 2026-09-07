/**
 * Edge case tests for CSV export logic.
 *
 * Imports the real escapeCSV/buildCSV from lib/finances/csv.ts (the module
 * app/api/brand/export/route.ts itself imports from) instead of a local
 * copy, so these tests can't drift from the actual implementation.
 */
import { describe, it, expect } from "vitest";
import { escapeCSV, buildCSV } from "@/lib/finances/csv";

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("CSV Export — escapeCSV", () => {
  it("creator names containing commas are properly quoted", () => {
    const result = escapeCSV("Smith, John");
    expect(result).toBe('"Smith, John"');
  });

  it("creator names containing double quotes are escaped with double-double-quotes", () => {
    const result = escapeCSV('John "JD" Smith');
    expect(result).toBe('"John ""JD"" Smith"');
  });

  it("values with both commas and quotes are handled", () => {
    const result = escapeCSV('Hello, "World"');
    expect(result).toBe('"Hello, ""World"""');
  });

  it("values with newlines are properly quoted", () => {
    const result = escapeCSV("Line 1\nLine 2");
    expect(result).toBe('"Line 1\nLine 2"');
  });

  it("unicode characters are handled correctly", () => {
    const result = escapeCSV("Joao da Silva");
    expect(result).toBe("Joao da Silva");
  });

  it("unicode with special CSV chars is quoted", () => {
    const result = escapeCSV("Tokyo, Japan");
    expect(result).toBe('"Tokyo, Japan"');
  });

  it("emoji characters pass through", () => {
    const result = escapeCSV("Creator Name 🎬");
    expect(result).toBe("Creator Name 🎬");
  });

  it("CJK characters pass through", () => {
    const result = escapeCSV("田中太郎");
    expect(result).toBe("田中太郎");
  });

  it("Arabic characters pass through", () => {
    const result = escapeCSV("محمد");
    expect(result).toBe("محمد");
  });

  it("null values become empty string", () => {
    expect(escapeCSV(null)).toBe("");
  });

  it("undefined values become empty string", () => {
    expect(escapeCSV(undefined)).toBe("");
  });

  it("numbers are converted to string", () => {
    expect(escapeCSV(12345)).toBe("12345");
  });

  it("empty string remains empty", () => {
    expect(escapeCSV("")).toBe("");
  });

  // ── CSV formula-injection guard ─────────────────────────────────────────
  it("a normal creator name round-trips unchanged", () => {
    expect(escapeCSV("Jane Smith")).toBe("Jane Smith");
  });

  it.each(["=cmd|' /C calc'!A1", "+1+1", "-2+3", "@SUM(1+1)", "\tSUM(1)"])(
    "neutralises a formula-leading string value %j with a leading single quote",
    (payload) => {
      const result = escapeCSV(payload);
      expect(result).toBe(`'${payload}`);
      expect(result.startsWith("=")).toBe(false);
      expect(result.startsWith("+")).toBe(false);
      expect(result.startsWith("-")).toBe(false);
      expect(result.startsWith("@")).toBe(false);
    },
  );

  it("a value needing BOTH the formula guard and comma/quote escaping gets both", () => {
    const result = escapeCSV('=cmd,"gotcha"');
    expect(result).toBe('"\'=cmd,""gotcha"""');
  });

  it("does NOT guard numeric cells — a negative number is a legitimate value, not an injection", () => {
    // -5 is a computed amount (e.g. an adjustment), not attacker text.
    expect(escapeCSV(-5)).toBe("-5");
  });
});

describe("CSV Export — buildCSV", () => {
  it("export with no data returns CSV with headers only", () => {
    const csv = buildCSV(
      ["Creator", "Email", "Videos", "Views", "Base Pay", "Bonus", "Total"],
      []
    );
    expect(csv).toBe(
      "Creator,Email,Videos,Views,Base Pay,Bonus,Total"
    );
    // Only one line (headers), no data rows
    expect(csv.split("\n")).toHaveLength(1);
  });

  it("builds correct CSV with data rows", () => {
    const csv = buildCSV(
      ["Name", "Amount"],
      [
        ["Alice", 100],
        ["Bob", 200],
      ]
    );
    const lines = csv.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("Name,Amount");
    expect(lines[1]).toBe("Alice,100");
    expect(lines[2]).toBe("Bob,200");
  });

  it("handles mixed special characters in data rows", () => {
    const csv = buildCSV(
      ["Creator", "Notes"],
      [
        ['Smith, John', 'Said "hello"'],
        ["田中太郎", "Normal text"],
      ]
    );
    const lines = csv.split("\n");
    expect(lines[1]).toBe('"Smith, John","Said ""hello"""');
    expect(lines[2]).toBe("田中太郎,Normal text");
  });

  it("headers with commas are properly escaped", () => {
    const csv = buildCSV(["Name, Full", "Amount"], []);
    expect(csv).toBe('"Name, Full",Amount');
  });

  it("a formula-leading string cell is neutralised while a sibling numeric cell is untouched", () => {
    const csv = buildCSV(
      ["Creator", "Total"],
      [["=HYPERLINK(\"http://evil\")", -5]],
    );
    const lines = csv.split("\n");
    expect(lines[1]).toBe('"\'=HYPERLINK(""http://evil"")",-5');
  });
});
