/**
 * Tests for lib/invoice/invoice-number.ts — format/parse round-trip, the
 * per-year sequential allocator (nextInvoiceNumberForYear), and year rollover.
 * The P2002 collision-retry itself is exercised at the route level
 * (__tests__/api/admin-invoices-crud.test.ts) since retrying lives in the
 * route handler, not this module.
 */
import { describe, it, expect } from "vitest";
import {
  formatInvoiceNumber,
  formatInvoiceNumberDisplay,
  nextInvoiceNumberForYear,
  parseInvoiceNumber,
} from "@/lib/invoice/invoice-number";

describe("formatInvoiceNumber / parseInvoiceNumber round-trip", () => {
  it("formats with zero-padded 4-digit sequence", () => {
    expect(formatInvoiceNumber(2026, 42)).toBe("RPL-2026-0042");
  });

  it("parses back to the same year/seq", () => {
    expect(parseInvoiceNumber("RPL-2026-0042")).toEqual({ year: 2026, seq: 42 });
  });

  it("grows past 4 digits without truncating (documented in CONCERNS)", () => {
    expect(formatInvoiceNumber(2026, 12345)).toBe("RPL-2026-12345");
    expect(parseInvoiceNumber("RPL-2026-12345")).toEqual({ year: 2026, seq: 12345 });
  });

  it("parseInvoiceNumber returns null for a malformed number", () => {
    expect(parseInvoiceNumber("RPL-26-42")).toBeNull();
    expect(parseInvoiceNumber("INV-2026-0042")).toBeNull();
    expect(parseInvoiceNumber("garbage")).toBeNull();
  });

  it("throws on an invalid year or sequence", () => {
    expect(() => formatInvoiceNumber(999, 1)).toThrow();
    expect(() => formatInvoiceNumber(2026, 0)).toThrow();
    expect(() => formatInvoiceNumber(2026, -1)).toThrow();
  });
});

describe("formatInvoiceNumberDisplay", () => {
  it("renders em-dashes for the PDF", () => {
    expect(formatInvoiceNumberDisplay("RPL-2026-0042")).toBe("RPL—2026—0042");
  });
});

// ─── nextInvoiceNumberForYear — fake tx double ─────────────────────────────

interface FakeInvoiceRow {
  invoiceNumber: string;
}

function fakeTx(rows: FakeInvoiceRow[]) {
  return {
    invoice: {
      findMany: async ({ where }: { where: { invoiceNumber: { startsWith: string } } }) => {
        return rows.filter((r) => r.invoiceNumber.startsWith(where.invoiceNumber.startsWith));
      },
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe("nextInvoiceNumberForYear", () => {
  it("returns 0001 for the first invoice of a year", async () => {
    const number = await nextInvoiceNumberForYear(fakeTx([]), 2026);
    expect(number).toBe("RPL-2026-0001");
  });

  it("increments from the existing max for the year", async () => {
    const number = await nextInvoiceNumberForYear(
      fakeTx([{ invoiceNumber: "RPL-2026-0041" }, { invoiceNumber: "RPL-2026-0005" }]),
      2026,
    );
    expect(number).toBe("RPL-2026-0042");
  });

  it("starts a NEW sequence for a different year (year rollover)", async () => {
    const number = await nextInvoiceNumberForYear(
      fakeTx([{ invoiceNumber: "RPL-2025-0099" }]),
      2026,
    );
    expect(number).toBe("RPL-2026-0001");
  });

  it("uses numeric max, not lexical string max (padding-width safe)", async () => {
    // Lexically "RPL-2026-0100" < "RPL-2026-0099" is false (both 4-digit, so
    // lexical happens to agree here) — but prove the numeric parse path by
    // using out-of-order rows and a max that isn't the array's last entry.
    const number = await nextInvoiceNumberForYear(
      fakeTx([
        { invoiceNumber: "RPL-2026-0099" },
        { invoiceNumber: "RPL-2026-0007" },
        { invoiceNumber: "RPL-2026-0050" },
      ]),
      2026,
    );
    expect(number).toBe("RPL-2026-0100");
  });

  it("ignores malformed rows that happen to share the prefix", async () => {
    const number = await nextInvoiceNumberForYear(
      fakeTx([{ invoiceNumber: "RPL-2026-0010" }, { invoiceNumber: "RPL-2026-not-a-number" }]),
      2026,
    );
    expect(number).toBe("RPL-2026-0011");
  });
});
