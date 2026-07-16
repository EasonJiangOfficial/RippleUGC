/**
 * Invoice numbering — "RPL-{YYYY}-{NNNN}" (stored ASCII, em-dash-rendered
 * "RPL—{YYYY}—{NNNN}" on the PDF). Per-year sequence, server-assigned inside
 * a transaction; NNNN is zero-padded to 4 digits (grows past 4 digits only
 * once a single year exceeds 9999 invoices — see CONCERNS in the build
 * report). The number is immutable once the invoice is ISSUED
 * (enforced in invoice-service.ts, not here).
 */
import type { Prisma } from "@prisma/client";

const NUMBER_RE = /^RPL-(\d{4})-(\d{4,})$/;

/** Build a numbering-format invoice number from a year + sequence. */
export function formatInvoiceNumber(year: number, seq: number): string {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new Error(`formatInvoiceNumber: invalid year ${year}`);
  }
  if (!Number.isInteger(seq) || seq < 1) {
    throw new Error(`formatInvoiceNumber: invalid sequence ${seq}`);
  }
  return `RPL-${year}-${String(seq).padStart(4, "0")}`;
}

/** Render the stored ASCII number with em-dashes for the PDF. */
export function formatInvoiceNumberDisplay(invoiceNumber: string): string {
  return invoiceNumber.replace(/-/g, "—");
}

/** Parse a stored invoice number into its year + sequence parts, or null. */
export function parseInvoiceNumber(
  invoiceNumber: string,
): { year: number; seq: number } | null {
  const match = NUMBER_RE.exec(invoiceNumber);
  if (!match) return null;
  return { year: Number(match[1]), seq: Number(match[2]) };
}

/**
 * Compute the next sequential invoice number for the given year within an
 * open transaction. Reads every existing number for the year and takes the
 * numeric max (never trusts lexical string ordering, which breaks once the
 * padding width grows past 4 digits) — bounded by realistic per-year invoice
 * volume, so this scan stays cheap.
 *
 * Callers MUST retry on a P2002 unique-constraint collision (a concurrent
 * transaction can race this read) — see createInvoice in invoice-service.ts.
 */
export async function nextInvoiceNumberForYear(
  tx: Prisma.TransactionClient,
  year: number,
): Promise<string> {
  const prefix = `RPL-${year}-`;
  const existing = await tx.invoice.findMany({
    where: { invoiceNumber: { startsWith: prefix } },
    select: { invoiceNumber: true },
  });
  let maxSeq = 0;
  for (const row of existing) {
    const parsed = parseInvoiceNumber(row.invoiceNumber);
    if (parsed && parsed.year === year && parsed.seq > maxSeq) {
      maxSeq = parsed.seq;
    }
  }
  return formatInvoiceNumber(year, maxSeq + 1);
}
