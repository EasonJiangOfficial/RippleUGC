/**
 * Unit tests for lib/invoice/invoice-service.ts — validation schema, server-
 * computed totals (the tamper-resistance boundary), lifecycle guards, and
 * the auto-composed copy variants.
 */
import { describe, it, expect } from "vitest";
import {
  MAX_LINE_ITEMS,
  MAX_MONEY_FIELD,
  MAX_QUANTITY_FIELD,
  MAX_TOTAL,
  InvoiceTotalOverflowError,
  assertIssuable,
  assertMarkPayable,
  assertMutable,
  assertPdfServable,
  assertVoidable,
  composeCoverParagraph,
  composeNotesParagraph,
  composePaymentLine,
  composeQuestionsLine,
  composeServiceDescriptor,
  composeTotalTileCaption,
  computeInvoiceTotals,
  defaultPaymentMethods,
  invoiceInputSchema,
  normalizeStructureFields,
} from "@/lib/invoice/invoice-service";

const baseInput = {
  brandId: "brand-1",
  structure: "SEAT_BASED" as const,
  seats: 25,
  perSeat: 49,
  invoiceDate: "2026-07-15T00:00:00.000Z",
  dueDate: "2026-07-15T00:00:00.000Z",
  billToName: "Creator Catalyst",
  lineItems: [{ title: "Ripple UGC — Creator Access", quantity: 25, unitAmount: 49 }],
};

// ─── invoiceInputSchema — SEAT_BASED / FLAT_MONTHLY required fields ─────────

describe("invoiceInputSchema", () => {
  it("accepts a valid SEAT_BASED input", () => {
    const result = invoiceInputSchema.safeParse(baseInput);
    expect(result.success).toBe(true);
  });

  it("rejects SEAT_BASED without seats", () => {
    const { seats, ...rest } = baseInput;
    const result = invoiceInputSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it("rejects SEAT_BASED without perSeat", () => {
    const { perSeat, ...rest } = baseInput;
    const result = invoiceInputSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it("accepts a valid FLAT_MONTHLY input", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      structure: "FLAT_MONTHLY",
      flatMonthly: 500,
    });
    expect(result.success).toBe(true);
  });

  it("rejects FLAT_MONTHLY without flatMonthly", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      structure: "FLAT_MONTHLY",
    });
    expect(result.success).toBe(false);
  });

  it("rejects zero seats", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, seats: 0 });
    expect(result.success).toBe(false);
  });

  it("rejects negative seats", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, seats: -5 });
    expect(result.success).toBe(false);
  });

  it("rejects NaN seats", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, seats: NaN });
    expect(result.success).toBe(false);
  });

  it("rejects negative line-item unitAmount", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      lineItems: [{ title: "x", quantity: 1, unitAmount: -10 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects zero/negative line-item quantity", () => {
    expect(
      invoiceInputSchema.safeParse({
        ...baseInput,
        lineItems: [{ title: "x", quantity: 0, unitAmount: 10 }],
      }).success,
    ).toBe(false);
    expect(
      invoiceInputSchema.safeParse({
        ...baseInput,
        lineItems: [{ title: "x", quantity: -1, unitAmount: 10 }],
      }).success,
    ).toBe(false);
  });

  it("rejects dueDate before invoiceDate", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      invoiceDate: "2026-07-15T00:00:00.000Z",
      dueDate: "2026-07-01T00:00:00.000Z",
    });
    expect(result.success).toBe(false);
  });

  it("accepts dueDate equal to invoiceDate", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      invoiceDate: "2026-07-15T00:00:00.000Z",
      dueDate: "2026-07-15T00:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("rejects an invalid payment method value", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      paymentMethods: ["BITCOIN"],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an empty paymentMethods array", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, paymentMethods: [] });
    expect(result.success).toBe(false);
  });

  it(`rejects more than ${MAX_LINE_ITEMS} line items (page-2 layout cap)`, () => {
    const lineItems = Array.from({ length: MAX_LINE_ITEMS + 1 }, (_, i) => ({
      title: `Item ${i}`,
      quantity: 1,
      unitAmount: 10,
    }));
    const result = invoiceInputSchema.safeParse({ ...baseInput, lineItems });
    expect(result.success).toBe(false);
  });

  it(`accepts exactly ${MAX_LINE_ITEMS} line items`, () => {
    const lineItems = Array.from({ length: MAX_LINE_ITEMS }, (_, i) => ({
      title: `Item ${i}`,
      quantity: 1,
      unitAmount: 10,
    }));
    const result = invoiceInputSchema.safeParse({ ...baseInput, lineItems });
    expect(result.success).toBe(true);
  });

  it("rejects an empty lineItems array", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, lineItems: [] });
    expect(result.success).toBe(false);
  });

  it("rejects a blank line-item title", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      lineItems: [{ title: "   ", quantity: 1, unitAmount: 10 }],
    });
    expect(result.success).toBe(false);
  });

  // ─── Decimal(12,2) overflow caps ──────────────────────────────────────────

  it("rejects a line-item unitAmount above MAX_MONEY_FIELD", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      lineItems: [{ title: "x", quantity: 1, unitAmount: MAX_MONEY_FIELD + 0.01 }],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a line-item unitAmount exactly at MAX_MONEY_FIELD", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      lineItems: [{ title: "x", quantity: 1, unitAmount: MAX_MONEY_FIELD }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects a line-item quantity above MAX_QUANTITY_FIELD", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      lineItems: [{ title: "x", quantity: MAX_QUANTITY_FIELD + 1, unitAmount: 10 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects seats above MAX_QUANTITY_FIELD", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, seats: MAX_QUANTITY_FIELD + 1 });
    expect(result.success).toBe(false);
  });

  it("rejects perSeat above MAX_MONEY_FIELD", () => {
    const result = invoiceInputSchema.safeParse({ ...baseInput, perSeat: MAX_MONEY_FIELD + 0.01 });
    expect(result.success).toBe(false);
  });

  it("rejects flatMonthly above MAX_MONEY_FIELD", () => {
    const result = invoiceInputSchema.safeParse({
      ...baseInput,
      structure: "FLAT_MONTHLY",
      flatMonthly: MAX_MONEY_FIELD + 0.01,
      seats: undefined,
      perSeat: undefined,
    });
    expect(result.success).toBe(false);
  });
});

// ─── normalizeStructureFields — cross-structure fields ignored ─────────────

describe("normalizeStructureFields", () => {
  it("nulls flatMonthly for SEAT_BASED even when present in input", () => {
    const parsed = invoiceInputSchema.parse({ ...baseInput, flatMonthly: 999 });
    const normalized = normalizeStructureFields(parsed);
    expect(normalized.flatMonthly).toBeNull();
    expect(normalized.seats).toBe(25);
    expect(normalized.perSeat).toBe(49);
  });

  it("nulls seats/perSeat for FLAT_MONTHLY even when present in input", () => {
    const parsed = invoiceInputSchema.parse({
      ...baseInput,
      structure: "FLAT_MONTHLY",
      flatMonthly: 500,
      seats: 10,
      perSeat: 20,
    });
    const normalized = normalizeStructureFields(parsed);
    expect(normalized.seats).toBeNull();
    expect(normalized.perSeat).toBeNull();
    expect(normalized.flatMonthly).toBe(500);
  });
});

// ─── computeInvoiceTotals — the tamper-resistance boundary ─────────────────

describe("computeInvoiceTotals", () => {
  it("computes amount = quantity * unitAmount per item", () => {
    const result = computeInvoiceTotals(
      [{ title: "A", quantity: 25, unitAmount: 49 }],
      0,
    );
    expect(result.lineItems[0].amount).toBe(1225);
    expect(result.subtotal).toBe(1225);
    expect(result.total).toBe(1225);
  });

  it("IGNORES any client-supplied amount/subtotal/total (recomputes from inputs)", () => {
    // Simulates a tampered payload where the caller passed extraneous fields —
    // computeInvoiceTotals's signature doesn't even accept them, so a client
    // that posts total=$1 alongside real line items gets the REAL computed
    // total back, never the tampered one.
    const result = computeInvoiceTotals(
      [{ title: "A", quantity: 25, unitAmount: 49 }],
      0,
    );
    expect(result.total).not.toBe(1);
    expect(result.total).toBe(1225);
  });

  it("sums multiple line items", () => {
    const result = computeInvoiceTotals(
      [
        { title: "A", quantity: 2, unitAmount: 10 },
        { title: "B", quantity: 1, unitAmount: 5 },
      ],
      0,
    );
    expect(result.subtotal).toBe(25);
  });

  it("adds tax to the total", () => {
    const result = computeInvoiceTotals([{ title: "A", quantity: 1, unitAmount: 100 }], 8.5);
    expect(result.subtotal).toBe(100);
    expect(result.tax).toBe(8.5);
    expect(result.total).toBe(108.5);
  });

  it("assigns sequential sortOrder matching input order", () => {
    const result = computeInvoiceTotals(
      [
        { title: "First", quantity: 1, unitAmount: 1 },
        { title: "Second", quantity: 1, unitAmount: 1 },
      ],
      0,
    );
    expect(result.lineItems[0].sortOrder).toBe(0);
    expect(result.lineItems[1].sortOrder).toBe(1);
  });

  it("rounds to cents (avoids float drift)", () => {
    const result = computeInvoiceTotals(
      [{ title: "A", quantity: 3, unitAmount: 0.1 }],
      0,
    );
    // 3 * 0.1 = 0.30000000000000004 in raw float
    expect(result.lineItems[0].amount).toBe(0.3);
  });

  // ─── Computed-total overflow guard (belt-and-suspenders on top of the
  // ─── per-field zod caps — catches quantity * unitAmount overflowing the
  // ─── Decimal(12,2) column even when each field is individually in-bounds)

  it("throws InvoiceTotalOverflowError when quantity * unitAmount (both individually under-cap) exceeds MAX_TOTAL", () => {
    // quantity=2000 <= MAX_QUANTITY_FIELD (99_999); unitAmount=9_999_999 <=
    // MAX_MONEY_FIELD (9_999_999.99) — both pass the per-field zod caps, but
    // their product (19,999,998,000) blows well past MAX_TOTAL.
    expect(() => computeInvoiceTotals([{ title: "A", quantity: 2000, unitAmount: 9_999_999 }], 0)).toThrow(
      InvoiceTotalOverflowError,
    );
  });

  it("throws InvoiceTotalOverflowError when subtotal + tax exceeds MAX_TOTAL", () => {
    expect(() =>
      computeInvoiceTotals([{ title: "A", quantity: 1, unitAmount: MAX_TOTAL }], MAX_TOTAL),
    ).toThrow(InvoiceTotalOverflowError);
  });

  it("does NOT throw at exactly MAX_TOTAL", () => {
    const result = computeInvoiceTotals([{ title: "A", quantity: 1, unitAmount: MAX_TOTAL }], 0);
    expect(result.total).toBe(MAX_TOTAL);
  });
});

// ─── Lifecycle guards ────────────────────────────────────────────────────────

describe("lifecycle guards", () => {
  it("assertMutable: DRAFT is mutable", () => {
    expect(assertMutable("DRAFT").ok).toBe(true);
  });
  it("assertMutable: ISSUING/ISSUED/PAID/VOID are not mutable", () => {
    expect(assertMutable("ISSUING").ok).toBe(false); // in-flight issuance is not editable/deletable
    expect(assertMutable("ISSUED").ok).toBe(false);
    expect(assertMutable("PAID").ok).toBe(false);
    expect(assertMutable("VOID").ok).toBe(false);
  });

  it("assertIssuable: only DRAFT can be issued", () => {
    expect(assertIssuable("DRAFT").ok).toBe(true);
    expect(assertIssuable("ISSUING").ok).toBe(false); // already mid-issuance
    expect(assertIssuable("ISSUED").ok).toBe(false);
    expect(assertIssuable("PAID").ok).toBe(false);
    expect(assertIssuable("VOID").ok).toBe(false);
  });

  it("assertMarkPayable: only a FINALIZED ISSUED (s3Path present) can be marked paid", () => {
    const s3 = "invoices/x.pdf";
    expect(assertMarkPayable("ISSUED", s3).ok).toBe(true);
    // An in-flight ISSUING row (never has a frozen PDF) is 'still issuing'.
    expect(assertMarkPayable("ISSUING", null).ok).toBe(false);
    // Defensive: an ISSUED row whose s3Path finalize hasn't landed is also rejected.
    expect(assertMarkPayable("ISSUED", null).ok).toBe(false);
    expect(assertMarkPayable("ISSUING", null).error).toMatch(/still issuing/i);
    expect(assertMarkPayable("DRAFT", null).ok).toBe(false);
    expect(assertMarkPayable("PAID", s3).ok).toBe(false);
    expect(assertMarkPayable("VOID", null).ok).toBe(false);
  });

  it("assertVoidable: DRAFT, ISSUING and ISSUED can be voided; PAID/VOID cannot", () => {
    expect(assertVoidable("DRAFT").ok).toBe(true);
    expect(assertVoidable("ISSUING").ok).toBe(true); // operator lever to clear a stuck issuance
    expect(assertVoidable("ISSUED").ok).toBe(true);
    expect(assertVoidable("PAID").ok).toBe(false);
    expect(assertVoidable("VOID").ok).toBe(false);
  });

  it("assertPdfServable: DRAFT previews; ISSUED/PAID serve frozen; VOID and s3Path-null incomplete are blocked", () => {
    const s3 = "invoices/x.pdf";
    expect(assertPdfServable("DRAFT", null).ok).toBe(true); // on-demand preview
    expect(assertPdfServable("ISSUED", s3).ok).toBe(true);
    expect(assertPdfServable("PAID", s3).ok).toBe(true);
    expect(assertPdfServable("VOID", s3).ok).toBe(false);
    // A post-DRAFT row with no frozen copy must NOT be re-rendered — 'incomplete'.
    expect(assertPdfServable("ISSUING", null).ok).toBe(false);
    expect(assertPdfServable("ISSUING", null).error).toMatch(/incomplete/i);
    expect(assertPdfServable("ISSUED", null).ok).toBe(false); // stuck finalize
  });
});

// ─── Auto-composed copy ──────────────────────────────────────────────────────

describe("composeCoverParagraph", () => {
  it("SEAT_BASED: mentions seat count and per-seat rate", () => {
    const text = composeCoverParagraph({
      structure: "SEAT_BASED",
      brandName: "Creator Catalyst",
      seats: 25,
      perSeat: 49,
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
      coverNote: null,
    });
    expect(text).toContain("25 creators");
    expect(text).toContain("$49.00 per creator seat");
    expect(text).toContain("July 2026");
  });

  it("FLAT_MONTHLY: mentions flat monthly fee, not seat count", () => {
    const text = composeCoverParagraph({
      structure: "FLAT_MONTHLY",
      brandName: "Creator Catalyst",
      seats: null,
      perSeat: null,
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
      coverNote: null,
    });
    expect(text).toContain("flat monthly fee");
    expect(text).not.toContain("creator seat");
  });

  it("uses the coverNote override verbatim when provided", () => {
    const text = composeCoverParagraph({
      structure: "SEAT_BASED",
      brandName: "X",
      seats: 5,
      perSeat: 10,
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
      coverNote: "Custom override text.",
    });
    expect(text).toBe("Custom override text.");
  });
});

describe("composeQuestionsLine", () => {
  it("SEAT_BASED mentions seats or billing", () => {
    expect(composeQuestionsLine("SEAT_BASED")).toMatch(/seats or billing/);
  });
  it("FLAT_MONTHLY mentions billing only", () => {
    const line = composeQuestionsLine("FLAT_MONTHLY");
    expect(line).toMatch(/billing/);
    expect(line).not.toMatch(/seats or billing/);
  });
});

describe("composeServiceDescriptor", () => {
  it("differs between SEAT_BASED and FLAT_MONTHLY", () => {
    expect(composeServiceDescriptor("SEAT_BASED")).not.toBe(composeServiceDescriptor("FLAT_MONTHLY"));
  });
});

describe("composeNotesParagraph", () => {
  it("SEAT_BASED default mentions active seat count", () => {
    const text = composeNotesParagraph({ structure: "SEAT_BASED", seats: 25, notes: null });
    expect(text).toContain("25 active creators");
  });
  it("uses the notes override verbatim when provided", () => {
    const text = composeNotesParagraph({ structure: "SEAT_BASED", seats: 25, notes: "Custom notes." });
    expect(text).toBe("Custom notes.");
  });
});

describe("composeTotalTileCaption", () => {
  it("SEAT_BASED: '{N} CREATORS × ${rate} / SEAT'", () => {
    const caption = composeTotalTileCaption({
      structure: "SEAT_BASED",
      seats: 25,
      perSeat: 49,
      periodLabel: null,
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
    });
    expect(caption).toBe("25 CREATORS × $49.00 / SEAT");
  });

  it("FLAT_MONTHLY: 'FLAT MONTHLY FEE — {MON YYYY}'", () => {
    const caption = composeTotalTileCaption({
      structure: "FLAT_MONTHLY",
      seats: null,
      perSeat: null,
      periodLabel: "July 2026",
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
    });
    expect(caption).toBe("FLAT MONTHLY FEE — JULY 2026");
  });

  it("switching structure flips the caption", () => {
    const seat = composeTotalTileCaption({
      structure: "SEAT_BASED",
      seats: 10,
      perSeat: 20,
      periodLabel: "July 2026",
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
    });
    const flat = composeTotalTileCaption({
      structure: "FLAT_MONTHLY",
      seats: 10,
      perSeat: 20,
      periodLabel: "July 2026",
      invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
    });
    expect(seat).not.toBe(flat);
  });
});

describe("composePaymentLine", () => {
  it("matches the reference join style for 3 methods (no oxford comma)", () => {
    expect(composePaymentLine(["ACH", "WIRE", "PAYPAL"])).toBe(
      "Payable via ACH wire transfer or PayPal.",
    );
  });
  it("joins 2 methods with 'or'", () => {
    expect(composePaymentLine(["PAYPAL", "WISE"])).toBe("Payable via PayPal or Wise.");
  });
  it("renders a single method without 'or'", () => {
    expect(composePaymentLine(["ACH"])).toBe("Payable via ACH.");
  });
  it("renders all four methods", () => {
    const line = composePaymentLine(defaultPaymentMethods());
    expect(line).toContain("PayPal");
    expect(line).toContain("Wise");
    expect(line).toContain("ACH");
    expect(line).toContain("wire transfer");
  });
});

describe("defaultPaymentMethods", () => {
  it("returns all 4 methods", () => {
    expect(defaultPaymentMethods()).toHaveLength(4);
  });
  it("returns a fresh array each call (no shared-mutation hazard)", () => {
    const a = defaultPaymentMethods();
    const b = defaultPaymentMethods();
    expect(a).not.toBe(b);
  });
});
