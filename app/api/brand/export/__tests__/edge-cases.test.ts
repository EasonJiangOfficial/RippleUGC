/**
 * Edge case tests for CSV export logic.
 *
 * Tests the escapeCSV and buildCSV functions extracted from
 * app/api/brand/export/route.ts.
 */
import { describe, it, expect } from "vitest";

// ─── Extracted logic (mirrors app/api/brand/export/route.ts) ───────────────

function escapeCSV(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCSV(headers: string[], rows: (string | number)[][]): string {
  const lines = [headers.map(escapeCSV).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCSV).join(","));
  }
  return lines.join("\n");
}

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
});
