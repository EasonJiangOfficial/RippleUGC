/**
 * UI-side shapes for the admin invoicing tab — mirror the API's
 * serializeInvoice() output (lib/invoice/invoice-serialize.ts). Kept as
 * plain types (no zod) since the API is the single source of validation
 * truth; the UI only needs shape safety for rendering/editing state.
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

export const PAYMENT_METHOD_LABEL: Record<InvoicePaymentMethod, string> = {
  PAYPAL: "PayPal",
  WISE: "Wise",
  ACH: "ACH",
  WIRE: "Wire transfer",
};

export interface InvoiceLineItemUI {
  id?: string;
  title: string;
  description: string;
  quantity: number;
  unitAmount: number;
  amount: number;
}

export interface InvoiceUI {
  id: string;
  invoiceNumber: string;
  brandId: string;
  status: InvoiceStatus;
  structure: InvoiceStructure;
  seats: number | null;
  perSeat: number | null;
  flatMonthly: number | null;
  currency: string;
  invoiceDate: string;
  dueDate: string | null;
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
  s3Path: string | null;
  createdAt: string;
  updatedAt: string;
  issuedAt: string | null;
  paidAt: string | null;
  lineItems: { id: string; title: string; description: string | null; quantity: number; unitAmount: number; amount: number }[];
}

export interface BrandOption {
  id: string;
  email: string;
  brandName: string | null;
}

export const MAX_LINE_ITEMS = 8;
