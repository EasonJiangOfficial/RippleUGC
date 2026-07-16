/**
 * Converts between Prisma's Invoice/InvoiceLineItem rows (Decimal money,
 * Date objects) and the two shapes routes/renderers need:
 *  - a JSON-serializable API response
 *  - InvoiceRenderData for lib/invoice/invoice-svg.ts (plain numbers)
 */
import type { Invoice, InvoiceLineItem } from "@prisma/client";
import { toNum } from "@/lib/money";
import type {
  InvoicePaymentMethod,
  InvoiceRenderData,
} from "@/lib/invoice/invoice-types";

export type InvoiceWithLineItems = Invoice & { lineItems: InvoiceLineItem[] };

function sortedLineItems(lineItems: InvoiceLineItem[]): InvoiceLineItem[] {
  return [...lineItems].sort((a, b) => a.sortOrder - b.sortOrder);
}

/** JSON-safe API response shape (Decimal -> number, Date -> ISO string). */
export function serializeInvoice(invoice: InvoiceWithLineItems) {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    brandId: invoice.brandId,
    status: invoice.status,
    structure: invoice.structure,
    seats: invoice.seats,
    perSeat: toNum(invoice.perSeat),
    flatMonthly: toNum(invoice.flatMonthly),
    currency: invoice.currency,
    invoiceDate: invoice.invoiceDate.toISOString(),
    dueDate: invoice.dueDate ? invoice.dueDate.toISOString() : null,
    terms: invoice.terms,
    periodLabel: invoice.periodLabel,
    subtotal: toNum(invoice.subtotal),
    tax: toNum(invoice.tax),
    total: toNum(invoice.total),
    paymentMethods: invoice.paymentMethods,
    notes: invoice.notes,
    billToName: invoice.billToName,
    billToEmail: invoice.billToEmail,
    billToLine: invoice.billToLine,
    coverNote: invoice.coverNote,
    s3Path: invoice.s3Path,
    createdBy: invoice.createdBy,
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString(),
    issuedAt: invoice.issuedAt ? invoice.issuedAt.toISOString() : null,
    paidAt: invoice.paidAt ? invoice.paidAt.toISOString() : null,
    lineItems: sortedLineItems(invoice.lineItems).map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description,
      quantity: toNum(item.quantity),
      unitAmount: toNum(item.unitAmount),
      amount: toNum(item.amount),
      sortOrder: item.sortOrder,
    })),
  };
}

/** Plain-number render data for the SVG/PDF builder. */
export function invoiceToRenderData(invoice: InvoiceWithLineItems): InvoiceRenderData {
  return {
    invoiceNumber: invoice.invoiceNumber,
    status: invoice.status,
    structure: invoice.structure,
    seats: invoice.seats,
    perSeat: invoice.perSeat === null ? null : toNum(invoice.perSeat),
    flatMonthly: invoice.flatMonthly === null ? null : toNum(invoice.flatMonthly),
    currency: invoice.currency,
    invoiceDate: invoice.invoiceDate,
    dueDate: invoice.dueDate,
    terms: invoice.terms,
    periodLabel: invoice.periodLabel,
    subtotal: toNum(invoice.subtotal),
    tax: toNum(invoice.tax),
    total: toNum(invoice.total),
    paymentMethods: invoice.paymentMethods as InvoicePaymentMethod[],
    notes: invoice.notes,
    billToName: invoice.billToName,
    billToEmail: invoice.billToEmail,
    billToLine: invoice.billToLine,
    coverNote: invoice.coverNote,
    lineItems: sortedLineItems(invoice.lineItems).map((item) => ({
      title: item.title,
      description: item.description,
      quantity: toNum(item.quantity),
      unitAmount: toNum(item.unitAmount),
      amount: toNum(item.amount),
      sortOrder: item.sortOrder,
    })),
  };
}
