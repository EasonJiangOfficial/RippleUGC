/**
 * RENDER tests — exercises the REAL resvg + pdf-lib pipeline (no mocks) so a
 * regression in font loading, SVG well-formedness, or PDF assembly fails
 * here rather than silently at deploy time. Slower than the pure-logic
 * suites (real rasterization) but bounded to a handful of cases.
 */
import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  RENDER_WIDTH_PX,
  RENDER_HEIGHT_PX,
  renderInvoicePagePngs,
  renderInvoicePdf,
} from "@/lib/invoice/invoice-pdf";
import { PAGE_H, PAGE_W } from "@/lib/invoice/invoice-svg";
import type { InvoiceRenderData } from "@/lib/invoice/invoice-types";

const sampleData: InvoiceRenderData = {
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

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readPngDimensions(bytes: Buffer): { width: number; height: number } {
  // IHDR chunk always starts at byte 16 for a valid PNG.
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

describe("renderInvoicePagePngs (real resvg render)", () => {
  it("produces two non-empty PNGs with the PNG signature", async () => {
    const { page1Png, page2Png } = await renderInvoicePagePngs(sampleData);
    expect(page1Png.length).toBeGreaterThan(1000);
    expect(page2Png.length).toBeGreaterThan(1000);
    expect([...page1Png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect([...page2Png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  });

  it("renders at the expected US-Letter aspect ratio and target width", async () => {
    const { page1Png } = await renderInvoicePagePngs(sampleData);
    const { width, height } = readPngDimensions(page1Png);
    expect(width).toBe(RENDER_WIDTH_PX);
    expect(height).toBe(RENDER_HEIGHT_PX);
    // Letter aspect ratio: 8.5 / 11 ≈ 0.7727 — allow a small rounding margin.
    const aspect = width / height;
    const letterAspect = PAGE_W / PAGE_H;
    expect(Math.abs(aspect - letterAspect)).toBeLessThan(0.01);
  });
}, 30_000);

describe("renderInvoicePdf (real resvg + pdf-lib pipeline)", () => {
  it("produces a PDF that starts with the %PDF header", async () => {
    const bytes = await renderInvoicePdf(sampleData);
    expect(bytes.subarray(0, 4).toString("ascii")).toBe("%PDF");
  });

  it("contains exactly 2 pages, each US Letter (612x792pt)", async () => {
    const bytes = await renderInvoicePdf(sampleData);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      expect(width).toBe(612);
      expect(height).toBe(792);
    }
  });
}, 30_000);
