/**
 * Shared types for the admin invoicing system. Kept dependency-free (no
 * Prisma imports) so lib/invoice/invoice-svg.ts stays a pure function of
 * plain data — easy to unit test and to call from a one-off render script.
 */

export type InvoiceStructure = "SEAT_BASED" | "FLAT_MONTHLY";
export type InvoiceStatus = "DRAFT" | "ISSUING" | "ISSUED" | "PAID" | "VOID";
export type InvoicePaymentMethod = "PAYPAL" | "WISE" | "ACH" | "WIRE";

export const ALL_PAYMENT_METHODS: readonly InvoicePaymentMethod[] = [
  "PAYPAL",
  "WISE",
  "ACH",
  "WIRE",
];

/** Human label used in the "Payable via {…}." line. */
export const PAYMENT_METHOD_LABEL: Record<InvoicePaymentMethod, string> = {
  PAYPAL: "PayPal",
  WISE: "Wise",
  ACH: "ACH",
  WIRE: "wire transfer",
};

export interface InvoiceLineItemData {
  title: string;
  description: string | null;
  quantity: number;
  unitAmount: number;
  amount: number;
  sortOrder: number;
}

/**
 * Fully-resolved data the SVG builder needs — no DB access inside
 * invoice-svg.ts. Money fields are plain numbers (already converted at the
 * lib/money.ts boundary); everything else is display-ready or close to it.
 */
export interface InvoiceRenderData {
  invoiceNumber: string; // stored ASCII form, e.g. "RPL-2026-0042"
  status: InvoiceStatus;
  structure: InvoiceStructure;
  seats: number | null;
  perSeat: number | null;
  flatMonthly: number | null;
  currency: string;
  invoiceDate: Date;
  dueDate: Date | null;
  terms: string;
  periodLabel: string | null;
  subtotal: number;
  tax: number;
  total: number;
  paymentMethods: InvoicePaymentMethod[];
  notes: string | null;
  billToName: string;
  billToEmail: string | null;
  billToLine: string | null;
  coverNote: string | null;
  lineItems: InvoiceLineItemData[];
}
