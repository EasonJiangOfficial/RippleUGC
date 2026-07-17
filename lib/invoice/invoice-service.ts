/**
 * Admin invoicing — validation, server-computed totals, lifecycle guards,
 * and the auto-composed copy variants (cover paragraph / notes / captions)
 * described in docs/maps/invoice-design-spec.md.
 *
 * Money rule (lib/money.ts): every persisted amount is a Prisma.Decimal
 * (12,2). Route handlers convert Decimal <-> number at the boundary; this
 * module works in plain numbers for validation/composition and returns
 * numbers for computeInvoiceTotals — callers persist via toDecimal().
 */
import { z } from "zod";
import { roundCents } from "@/lib/money";
import {
  ALL_PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  type InvoicePaymentMethod,
  type InvoiceStatus,
  type InvoiceStructure,
} from "@/lib/invoice/invoice-types";

// ─── Line-item cap ─────────────────────────────────────────────────────────

/**
 * Page-2's line-item table has finite vertical room before it collides with
 * the NOTES/PAYMENT column and the totals tile. Rather than silently
 * overflowing the layout (or growing a 3rd page the design spec doesn't
 * define), creates/updates that would exceed this are rejected with a
 * documented 400. See CONCERNS in the build report.
 */
export const MAX_LINE_ITEMS = 8;

// ─── Zod input schema ───────────────────────────────────────────────────────

const paymentMethodSchema = z.enum(["PAYPAL", "WISE", "ACH", "WIRE"]);

/**
 * Upper bounds on money/quantity fields — the DB column is
 * `Decimal(12, 2)` (max magnitude 9_999_999_999.99), and individual
 * unitAmount/perSeat/flatMonthly fields are capped well below that so that
 * quantity * unitAmount (or seats * perSeat) can't overflow the column
 * before the computed-total guard in computeInvoiceTotals even runs. See
 * MAX_TOTAL below for the belt-and-suspenders guard on the computed total.
 */
export const MAX_MONEY_FIELD = 9_999_999.99;
export const MAX_QUANTITY_FIELD = 99_999;

const lineItemInputSchema = z.object({
  title: z.string().trim().min(1, "Line item title is required").max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  quantity: z
    .number()
    .finite("Line item quantity must be a finite number")
    .positive("Line item quantity must be greater than zero")
    .max(MAX_QUANTITY_FIELD, `Line item quantity cannot exceed ${MAX_QUANTITY_FIELD}`),
  unitAmount: z
    .number()
    .finite("Line item unit amount must be a finite number")
    .nonnegative("Line item unit amount cannot be negative")
    .max(MAX_MONEY_FIELD, `Line item unit amount cannot exceed ${MAX_MONEY_FIELD}`),
});

export const invoiceInputSchema = z
  .object({
    brandId: z.string().min(1),
    structure: z.enum(["SEAT_BASED", "FLAT_MONTHLY"]),
    seats: z
      .number()
      .finite()
      .int()
      .positive()
      .max(MAX_QUANTITY_FIELD, `seats cannot exceed ${MAX_QUANTITY_FIELD}`)
      .nullable()
      .optional(),
    perSeat: z
      .number()
      .finite()
      .nonnegative()
      .max(MAX_MONEY_FIELD, `perSeat cannot exceed ${MAX_MONEY_FIELD}`)
      .nullable()
      .optional(),
    flatMonthly: z
      .number()
      .finite()
      .nonnegative()
      .max(MAX_MONEY_FIELD, `flatMonthly cannot exceed ${MAX_MONEY_FIELD}`)
      .nullable()
      .optional(),
    // The PDF renderer (lib/invoice/invoice-svg.ts fmtMoney + the page-2
    // currency chip) hardcodes the "$" glyph, so only USD renders correctly.
    // Accept USD (or omit -> defaults to USD); reject any other code with a
    // 400 rather than silently rendering non-USD amounts with a "$" sign.
    currency: z.literal("USD").optional(),
    invoiceDate: z.coerce.date(),
    dueDate: z.coerce.date().nullable().optional(),
    terms: z.string().trim().min(1).max(200).optional(),
    periodLabel: z.string().trim().max(100).nullable().optional(),
    tax: z.number().finite().nonnegative().optional(),
    paymentMethods: z.array(paymentMethodSchema).min(1).max(4).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    billToName: z.string().trim().min(1).max(200),
    billToEmail: z.string().trim().email().max(200).nullable().optional(),
    billToLine: z.string().trim().max(200).nullable().optional(),
    coverNote: z.string().trim().max(2000).nullable().optional(),
    lineItems: z.array(lineItemInputSchema).min(1).max(MAX_LINE_ITEMS, {
      message: `An invoice supports at most ${MAX_LINE_ITEMS} line items (page-2 layout cap)`,
    }),
  })
  .superRefine((data, ctx) => {
    if (data.structure === "SEAT_BASED") {
      if (data.seats === null || data.seats === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["seats"],
          message: "seats is required for a SEAT_BASED invoice",
        });
      }
      if (data.perSeat === null || data.perSeat === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["perSeat"],
          message: "perSeat is required for a SEAT_BASED invoice",
        });
      }
    } else {
      if (data.flatMonthly === null || data.flatMonthly === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["flatMonthly"],
          message: "flatMonthly is required for a FLAT_MONTHLY invoice",
        });
      }
    }
    if (data.dueDate && data.dueDate.getTime() < data.invoiceDate.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dueDate"],
        message: "dueDate cannot be before invoiceDate",
      });
    }
  });

export type InvoiceInput = z.infer<typeof invoiceInputSchema>;

/**
 * Cross-structure fields are IGNORED, not rejected (documented choice — the
 * brief permits either; this one tolerates a UI that keeps stale field
 * values around while the admin toggles the structure segmented control).
 * Called AFTER schema validation so the required-field checks above still
 * fire against the fields that actually matter for the chosen structure.
 */
export interface NormalizedStructureFields {
  seats: number | null;
  perSeat: number | null;
  flatMonthly: number | null;
}

export function normalizeStructureFields(input: InvoiceInput): NormalizedStructureFields {
  if (input.structure === "SEAT_BASED") {
    return { seats: input.seats ?? null, perSeat: input.perSeat ?? null, flatMonthly: null };
  }
  return { seats: null, perSeat: null, flatMonthly: input.flatMonthly ?? null };
}

// ─── Server-computed totals (NEVER trust client totals) ────────────────────

export interface ComputedLineItem {
  title: string;
  description: string | null;
  quantity: number;
  unitAmount: number;
  amount: number;
  sortOrder: number;
}

export interface ComputedTotals {
  lineItems: ComputedLineItem[];
  subtotal: number;
  tax: number;
  total: number;
}

/**
 * Belt-and-suspenders cap on the COMPUTED total, on top of the per-field
 * MAX_MONEY_FIELD/MAX_QUANTITY_FIELD caps in invoiceInputSchema. Per-field
 * caps alone don't stop quantity(99_999) * unitAmount(9_999_999.99) from
 * blowing well past the Decimal(12,2) column's max magnitude
 * (9_999_999_999.99) — that multiplication (or summing several large line
 * items, or a large subtotal + large tax) is exactly what this guard exists
 * to catch before the value ever reaches Prisma/Postgres.
 */
export const MAX_TOTAL = 9_999_999_999.99;

/**
 * Thrown by computeInvoiceTotals when the server-computed total (or
 * subtotal) would exceed what the Decimal(12,2) column can store. Callers
 * (the invoice create/update routes) catch this and return a clean 400
 * instead of letting a Decimal-overflow DB error surface as an uncaught 500.
 */
export class InvoiceTotalOverflowError extends Error {
  constructor(total: number) {
    super(`Invoice total ${total} exceeds the maximum storable amount (${MAX_TOTAL})`);
    this.name = "InvoiceTotalOverflowError";
  }
}

/**
 * Recomputes every line item's `amount` (quantity * unitAmount) and the
 * invoice subtotal/total server-side. Any client-supplied `amount`, `total`,
 * or `subtotal` field is discarded — this is the ONLY source of truth for
 * money on the invoice.
 *
 * Throws InvoiceTotalOverflowError if the computed subtotal or total would
 * exceed MAX_TOTAL (see caps rationale above) — per-field zod caps bound
 * each input, but not their product/sum.
 */
export function computeInvoiceTotals(
  lineItems: readonly { title: string; description?: string | null; quantity: number; unitAmount: number }[],
  taxAmount: number,
): ComputedTotals {
  const computed = lineItems.map((item, index) => ({
    title: item.title,
    description: item.description ?? null,
    quantity: item.quantity,
    unitAmount: item.unitAmount,
    amount: roundCents(item.quantity * item.unitAmount),
    sortOrder: index,
  }));
  const subtotal = roundCents(computed.reduce((sum, item) => sum + item.amount, 0));
  const tax = roundCents(taxAmount);
  const total = roundCents(subtotal + tax);
  if (subtotal > MAX_TOTAL || total > MAX_TOTAL) {
    throw new InvoiceTotalOverflowError(Math.max(subtotal, total));
  }
  return { lineItems: computed, subtotal, tax, total };
}

// ─── Lifecycle guards ────────────────────────────────────────────────────────

export interface LifecycleCheck {
  ok: boolean;
  error?: string;
}

/**
 * DRAFT invoices are fully editable/deletable; anything else is 409. An ISSUING
 * (in-flight issuance) row is explicitly NOT mutable/deletable — it is a transient
 * state owned by the issue() request that is mid-render/upload.
 */
export function assertMutable(status: InvoiceStatus): LifecycleCheck {
  if (status !== "DRAFT") {
    return { ok: false, error: `Invoice is ${statusLabel(status)} and can no longer be edited` };
  }
  return { ok: true };
}

/** Only a DRAFT invoice can be issued (an ISSUING row is already mid-issuance). */
export function assertIssuable(status: InvoiceStatus): LifecycleCheck {
  if (status !== "DRAFT") {
    return { ok: false, error: `Invoice is already ${statusLabel(status)}` };
  }
  return { ok: true };
}

/**
 * Only a FULLY-FINALIZED ISSUED invoice (status ISSUED AND a frozen s3Path) can
 * be marked paid. An in-flight ISSUING row — or, defensively, an ISSUED row whose
 * s3Path finalize has not landed — is rejected with a 'still issuing' 409 so a
 * payment can never be recorded against an invoice with no frozen money document.
 * Not idempotent by design: a second call on an already-PAID invoice 409s rather
 * than silently no-op, so a double-click surfaces instead of masking a state bug.
 */
export function assertMarkPayable(status: InvoiceStatus, s3Path: string | null): LifecycleCheck {
  if (status === "ISSUING" || (status === "ISSUED" && !s3Path)) {
    return {
      ok: false,
      error: "Invoice is still issuing — wait for issuance to finish before marking it paid",
    };
  }
  if (status !== "ISSUED") {
    return {
      ok: false,
      error: `Invoice must be issued before it can be marked paid (current status: ${statusLabel(status)})`,
    };
  }
  return { ok: true };
}

/**
 * DRAFT, ISSUING, or ISSUED invoices can be voided; PAID or already-VOID cannot.
 * Voiding an ISSUING row is the operator's manual lever to clear a stuck in-flight
 * issuance (e.g. one whose finalize exhausted its retries) — the compensating
 * revert / finalize CAS are attempt-scoped, so they never resurrect a voided row.
 */
export function assertVoidable(status: InvoiceStatus): LifecycleCheck {
  if (status === "PAID" || status === "VOID") {
    return { ok: false, error: `Invoice is ${statusLabel(status)} and cannot be voided` };
  }
  return { ok: true };
}

/**
 * PDF serving rules by status:
 *  - VOID: blocked (a voided invoice's PDF is never served).
 *  - DRAFT: allowed — rendered on-demand as a preview (no frozen copy exists).
 *  - ISSUING / ISSUED / PAID: must serve the FROZEN s3 copy. If s3Path is null the
 *    issuance is incomplete (an in-flight ISSUING row, or a stuck row whose
 *    finalize never landed) — return a 409 rather than silently re-rendering a
 *    supposedly-frozen document from live (possibly mutated) DB data.
 */
export function assertPdfServable(status: InvoiceStatus, s3Path: string | null): LifecycleCheck {
  if (status === "VOID") {
    return { ok: false, error: "Invoice is void" };
  }
  if (status !== "DRAFT" && !s3Path) {
    return {
      ok: false,
      error:
        "Invoice issuance is incomplete — the frozen PDF is not yet available. Please retry shortly.",
    };
  }
  return { ok: true };
}

/** Human-facing status word ('issuing' reads better than the raw enum). */
function statusLabel(status: InvoiceStatus): string {
  return status.toLowerCase();
}

// ─── Auto-composed copy (structure-driven, override-able) ──────────────────

function monthYear(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function composeCoverParagraph(params: {
  structure: InvoiceStructure;
  brandName: string;
  seats: number | null;
  perSeat: number | null;
  invoiceDate: Date;
  coverNote: string | null;
}): string {
  if (params.coverNote && params.coverNote.trim().length > 0) return params.coverNote.trim();
  const period = monthYear(params.invoiceDate);
  if (params.structure === "SEAT_BASED") {
    const seats = params.seats ?? 0;
    const rate = (params.perSeat ?? 0).toFixed(2);
    return `Thanks for putting your creators on Ripple. This invoice covers platform access for the ${seats} creators currently active on Ripple UGC, billed at $${rate} per creator seat for ${period}.`;
  }
  return `Thanks for putting your creators on Ripple. This invoice covers platform access for ${params.brandName} on Ripple UGC, billed as a flat monthly fee for ${period}.`;
}

export function composeQuestionsLine(structure: InvoiceStructure): string {
  const topic = structure === "SEAT_BASED" ? "seats or billing" : "billing";
  return `Full line-item detail is on the following page. Questions about ${topic}? Reach us any time at billing@rippleugc.com.`;
}

export function composeServiceDescriptor(structure: InvoiceStructure): string {
  return structure === "SEAT_BASED"
    ? "Per-creator platform licensing — student cohort"
    : "Platform licensing — flat monthly";
}

export function composeNotesParagraph(params: {
  structure: InvoiceStructure;
  seats: number | null;
  notes: string | null;
}): string {
  if (params.notes && params.notes.trim().length > 0) return params.notes.trim();
  if (params.structure === "SEAT_BASED") {
    const seats = params.seats ?? 0;
    return `Seat count reflects ${seats} active creators on Ripple UGC as of the issue date. Payment due upon receipt.`;
  }
  return "This is a flat monthly platform fee, independent of active seat count. Payment due upon receipt.";
}

export function composeTotalTileCaption(params: {
  structure: InvoiceStructure;
  seats: number | null;
  perSeat: number | null;
  periodLabel: string | null;
  invoiceDate: Date;
}): string {
  if (params.structure === "SEAT_BASED") {
    const seats = params.seats ?? 0;
    const rate = (params.perSeat ?? 0).toFixed(2);
    return `${seats} CREATORS × $${rate} / SEAT`;
  }
  const period = (params.periodLabel && params.periodLabel.trim()) || monthYear(params.invoiceDate).toUpperCase();
  return `FLAT MONTHLY FEE — ${period.toUpperCase()}`;
}

export function composePaymentLine(methods: readonly InvoicePaymentMethod[]): string {
  const labels = methods.map((m) => PAYMENT_METHOD_LABEL[m]);
  const joined = joinWithOr(labels);
  return `Payable via ${joined}.`;
}

/** "a, b, c or d" — matches the reference's "ACH wire transfer or PayPal"-style join. */
function joinWithOr(items: readonly string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} or ${items[1]}`;
  return `${items.slice(0, -1).join(" ")} or ${items[items.length - 1]}`;
}

// ─── Payment methods default ────────────────────────────────────────────────

export function defaultPaymentMethods(): InvoicePaymentMethod[] {
  return [...ALL_PAYMENT_METHODS];
}
