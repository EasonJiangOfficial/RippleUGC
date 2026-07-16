/**
 * Content assertions on the raw SVG markup produced by
 * lib/invoice/invoice-svg.ts — the pure layout builder. These check that
 * every variable field actually lands in the output text (not just that the
 * function doesn't throw), and that switching SEAT_BASED<->FLAT_MONTHLY
 * flips the composed copy.
 */
import { describe, it, expect } from "vitest";
import { buildInvoicePage1Svg, buildInvoicePage2Svg, __invoiceSvgInternals } from "@/lib/invoice/invoice-svg";
import type { InvoiceRenderData } from "@/lib/invoice/invoice-types";

const { wrapText, ellipsize, maxCharsForWidth } = __invoiceSvgInternals;

const seatData: InvoiceRenderData = {
  invoiceNumber: "RPL-2026-0042",
  status: "DRAFT",
  structure: "SEAT_BASED",
  seats: 25,
  perSeat: 49,
  flatMonthly: null,
  currency: "USD",
  invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
  dueDate: new Date("2026-07-15T00:00:00.000Z"),
  terms: "Due on receipt",
  periodLabel: "July 2026",
  subtotal: 1225,
  tax: 0,
  total: 1225,
  paymentMethods: ["ACH", "WIRE", "PAYPAL"],
  notes: null,
  billToName: "Creator Catalyst",
  billToEmail: null,
  billToLine: null,
  coverNote: null,
  lineItems: [
    {
      title: "Ripple UGC — Creator Access",
      description: "Platform access for Creator Catalyst students. Billed per active creator seat, July 2026.",
      quantity: 25,
      unitAmount: 49,
      amount: 1225,
      sortOrder: 0,
    },
  ],
};

const flatData: InvoiceRenderData = {
  ...seatData,
  structure: "FLAT_MONTHLY",
  seats: null,
  perSeat: null,
  flatMonthly: 500,
  subtotal: 500,
  total: 500,
  lineItems: [
    {
      title: "Ripple UGC — Platform Access",
      description: null,
      quantity: 1,
      unitAmount: 500,
      amount: 500,
      sortOrder: 0,
    },
  ],
};

describe("buildInvoicePage1Svg", () => {
  const svg = buildInvoicePage1Svg(seatData);

  it("is well-formed SVG for a US-Letter-proportioned page", () => {
    expect(svg).toContain("<svg");
    expect(svg).toContain('width="850"');
    expect(svg).toContain('height="1100"');
  });

  it("contains the org name", () => {
    expect(svg).toContain("Creator Catalyst");
  });

  it("contains the em-dash-rendered invoice number", () => {
    expect(svg).toContain("RPL—2026—0042");
  });

  it("contains the MM.DD.YYYY-formatted issue date", () => {
    expect(svg).toContain("07.15.2026");
  });

  it("contains the formatted total", () => {
    expect(svg).toContain("$1,225.00");
  });

  it("contains the page-1 marker", () => {
    expect(svg).toContain("PAGE 1 OF 2");
  });

  it("SEAT_BASED cover paragraph mentions seat count and rate", () => {
    expect(svg).toContain("25 creators");
    expect(svg).toContain("$49.00 per creator seat");
  });

  it("FLAT_MONTHLY cover paragraph differs from SEAT_BASED", () => {
    const flatSvg = buildInvoicePage1Svg(flatData);
    expect(flatSvg).toContain("flat monthly fee");
    expect(flatSvg).not.toContain("per creator seat");
  });
});

describe("buildInvoicePage2Svg", () => {
  const svg = buildInvoicePage2Svg(seatData);

  it("is well-formed SVG for a US-Letter-proportioned page", () => {
    expect(svg).toContain("<svg");
    expect(svg).toContain('width="850"');
    expect(svg).toContain('height="1100"');
  });

  it("contains the org name in BILL TO", () => {
    expect(svg).toContain("Creator Catalyst");
  });

  it("contains the em-dash-rendered invoice number (stamp box + reference line)", () => {
    expect(svg).toContain("RPL—2026—0042");
  });

  it("contains the page-2 marker", () => {
    expect(svg).toContain("PAGE 2 OF 2");
  });

  it("contains every line-item title", () => {
    expect(svg).toContain("Ripple UGC — Creator Access");
  });

  it("contains the computed subtotal and total, formatted with thousands separator", () => {
    expect(svg).toContain("$1,225.00");
  });

  it("SEAT_BASED total-tile caption: '25 CREATORS × $49.00 / SEAT'", () => {
    expect(svg).toContain("25 CREATORS × $49.00 / SEAT");
  });

  it("FLAT_MONTHLY total-tile caption differs from SEAT_BASED", () => {
    const flatSvg = buildInvoicePage2Svg(flatData);
    expect(flatSvg).toContain("FLAT MONTHLY FEE");
    expect(flatSvg).not.toContain("CREATORS ×");
  });

  it("the payment-methods line matches the selected subset exactly", () => {
    expect(svg).toContain("Payable via ACH wire transfer or PayPal.");
  });

  it("a different payment-methods subset changes the line", () => {
    const wiseOnly = buildInvoicePage2Svg({ ...seatData, paymentMethods: ["WISE"] });
    expect(wiseOnly).toContain("Payable via Wise.");
    expect(wiseOnly).not.toContain("PayPal");
  });

  it("SEAT_BASED notes paragraph mentions active creator count", () => {
    expect(svg).toContain("25 active creators");
  });

  it("switching structure flips the notes paragraph", () => {
    const flatSvg = buildInvoicePage2Svg(flatData);
    expect(flatSvg).not.toContain("active creators");
  });

  it("renders every line item when multiple are present", () => {
    const multi = buildInvoicePage2Svg({
      ...seatData,
      lineItems: [
        { title: "Item One", description: null, quantity: 1, unitAmount: 10, amount: 10, sortOrder: 0 },
        { title: "Item Two", description: null, quantity: 2, unitAmount: 20, amount: 40, sortOrder: 1 },
      ],
    });
    expect(multi).toContain("Item One");
    expect(multi).toContain("Item Two");
  });

  it("long org names are ellipsized, not left to overflow", () => {
    const longName = "A".repeat(200);
    const longSvg = buildInvoicePage2Svg({ ...seatData, billToName: longName });
    expect(longSvg).not.toContain(longName);
    expect(longSvg).toContain("…");
  });

  // ─── Column overflow — long titles / unbroken description words ─────────
  // A line-item title (schema max 200 chars) or a long unbroken word inside
  // a description used to render verbatim past the QTY/UNIT PRICE/AMOUNT
  // columns. Both must now be clamped: titles ellipsized, descriptions
  // hard-broken so no single emitted <text> line ever exceeds the per-line
  // character cap for its column/font-size.

  function emittedTextLines(svg: string): string[] {
    return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  }

  it("a 200-char line-item title is ellipsized, not rendered past the QTY column", () => {
    const longTitle = "T".repeat(200);
    const svg = buildInvoicePage2Svg({
      ...seatData,
      lineItems: [{ title: longTitle, description: null, quantity: 1, unitAmount: 10, amount: 10, sortOrder: 0 }],
    });
    expect(svg).not.toContain(longTitle);

    const titleMaxChars = maxCharsForWidth(14, 380);
    // Several fixed labels (TERMS, TOTAL DUE, ...) also start with "T" — the
    // truncated title is specifically an all-"T" run (+ trailing ellipsis).
    const titleLine = emittedTextLines(svg).find((line) => /^T+…?$/.test(line));
    expect(titleLine).toBeDefined();
    expect(titleLine!.endsWith("…")).toBe(true);
    expect(titleLine!.length).toBeLessThanOrEqual(titleMaxChars);
  });

  it("a 400-char single unbroken word in a description is hard-broken across lines, never emitted as one run", () => {
    const longWord = "B".repeat(400);
    const svg = buildInvoicePage2Svg({
      ...seatData,
      lineItems: [
        { title: "Item", description: longWord, quantity: 1, unitAmount: 10, amount: 10, sortOrder: 0 },
      ],
    });
    expect(svg).not.toContain(longWord);
    // No emitted text node should ever carry more characters than the
    // longest column cap in use on this page (description column, 11pt).
    const descriptionMaxChars = maxCharsForWidth(11, 340);
    for (const line of emittedTextLines(svg)) {
      if (/^B+$/.test(line)) {
        expect(line.length).toBeLessThanOrEqual(descriptionMaxChars);
      }
    }
  });
});

describe("__invoiceSvgInternals — wrapText / ellipsize column-overflow guards", () => {
  it("ellipsize: a 200-char string is truncated to maxChars with a trailing ellipsis", () => {
    const longTitle = "T".repeat(200);
    const maxChars = maxCharsForWidth(14, 380);
    const result = ellipsize(longTitle, maxChars);
    expect(result.length).toBeLessThanOrEqual(maxChars);
    expect(result.endsWith("…")).toBe(true);
  });

  it("wrapText: a 400-char unbroken word is hard-broken into maxChars-sized chunks", () => {
    const longWord = "B".repeat(400);
    const maxChars = maxCharsForWidth(11, 340);
    const lines = wrapText(longWord, 11, 340);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(maxChars);
    }
    // Round-tripping the lines back together reproduces the original word
    // (no characters silently dropped).
    expect(lines.join("")).toBe(longWord);
  });

  it("wrapText: normal prose still wraps on whitespace as before (no regression)", () => {
    const lines = wrapText("the quick brown fox jumps over the lazy dog", 14, 200);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join(" ")).toBe("the quick brown fox jumps over the lazy dog");
  });
});
