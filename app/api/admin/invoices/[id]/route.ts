/**
 * GET    /api/admin/invoices/[id] — fetch one invoice with line items.
 * PATCH  /api/admin/invoices/[id] — edit a DRAFT invoice (409 once ISSUED+).
 * DELETE /api/admin/invoices/[id] — delete a DRAFT invoice (409 once ISSUED+).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { toDecimal } from "@/lib/money";
import {
  InvoiceTotalOverflowError,
  assertMutable,
  computeInvoiceTotals,
  defaultPaymentMethods,
  invoiceInputSchema,
  normalizeStructureFields,
} from "@/lib/invoice/invoice-service";
import { serializeInvoice } from "@/lib/invoice/invoice-serialize";

type Params = { params: Promise<{ id: string }> };

/**
 * Sentinel thrown inside the PATCH transaction when the guarded CAS finds the
 * invoice is no longer DRAFT (a concurrent issue() won between our read and
 * the write). Caught by the PATCH handler and turned into a 409 — it must
 * roll the transaction back so no line items are deleted / re-created.
 */
class InvoiceNoLongerDraftError extends Error {}

export async function GET(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;
  const { id } = await params;

  const invoice = await prisma.invoice.findUnique({
    where: { id },
    include: { lineItems: true },
  });
  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  return NextResponse.json({ invoice: serializeInvoice(invoice) });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;
  const { id } = await params;

  const existing = await prisma.invoice.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  const mutable = assertMutable(existing.status);
  if (!mutable.ok) {
    return NextResponse.json({ error: mutable.error }, { status: 409 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = invoiceInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const input = parsed.data;

  if (input.brandId !== existing.brandId) {
    const brand = await prisma.user.findUnique({
      where: { id: input.brandId },
      select: { id: true, role: true },
    });
    if (!brand || brand.role !== "BRAND") {
      return NextResponse.json({ error: "Brand not found" }, { status: 404 });
    }
  }

  const structureFields = normalizeStructureFields(input);
  let totals;
  try {
    totals = computeInvoiceTotals(input.lineItems, input.tax ?? 0);
  } catch (err) {
    if (err instanceof InvoiceTotalOverflowError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
  const paymentMethods = input.paymentMethods ?? defaultPaymentMethods();

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      // Guarded CAS FIRST: write every scalar field only if the row is still
      // DRAFT. The pre-read at :42 is outside any transaction, so a concurrent
      // issue() can flip DRAFT->ISSUED (uploading the frozen PDF) between that
      // read and here — an ISSUED invoice's money data is immutable, so a lost
      // race must 409 with ZERO partial writes. Ordering the CAS before the
      // destructive line-item deleteMany guarantees nothing is mutated/deleted
      // unless we actually own the DRAFT row (count === 1).
      const cas = await tx.invoice.updateMany({
        where: { id, status: "DRAFT" },
        data: {
          brandId: input.brandId,
          structure: input.structure,
          seats: structureFields.seats,
          perSeat: structureFields.perSeat === null ? null : toDecimal(structureFields.perSeat),
          flatMonthly:
            structureFields.flatMonthly === null ? null : toDecimal(structureFields.flatMonthly),
          currency: input.currency ?? "USD",
          invoiceDate: input.invoiceDate,
          dueDate: input.dueDate ?? null,
          terms: input.terms ?? "Due on receipt",
          periodLabel: input.periodLabel ?? null,
          subtotal: toDecimal(totals.subtotal),
          tax: toDecimal(totals.tax),
          total: toDecimal(totals.total),
          paymentMethods,
          notes: input.notes ?? null,
          billToName: input.billToName,
          billToEmail: input.billToEmail ?? null,
          billToLine: input.billToLine ?? null,
          coverNote: input.coverNote ?? null,
        },
      });
      if (cas.count === 0) {
        throw new InvoiceNoLongerDraftError();
      }
      await tx.invoiceLineItem.deleteMany({ where: { invoiceId: id } });
      return tx.invoice.update({
        where: { id },
        data: {
          lineItems: {
            create: totals.lineItems.map((item) => ({
              title: item.title,
              description: item.description,
              quantity: toDecimal(item.quantity),
              unitAmount: toDecimal(item.unitAmount),
              amount: toDecimal(item.amount),
              sortOrder: item.sortOrder,
            })),
          },
        },
        include: { lineItems: true },
      });
    });
  } catch (err) {
    if (err instanceof InvoiceNoLongerDraftError) {
      return NextResponse.json(
        { error: "Invoice can no longer be edited (status changed concurrently)" },
        { status: 409 },
      );
    }
    throw err;
  }

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;
  const { id } = await params;

  const existing = await prisma.invoice.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!existing) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  const mutable = assertMutable(existing.status);
  if (!mutable.ok) {
    return NextResponse.json({ error: mutable.error }, { status: 409 });
  }

  // CAS the delete on status: the pre-read above is outside any transaction,
  // so a concurrent issue() can flip DRAFT->ISSUED between it and here. An
  // ISSUED+ invoice is immutable — deleting it would cascade-wipe its line
  // items, leave an invoice-number gap, and orphan the frozen S3 PDF. Only
  // delete if the row is still DRAFT; a lost race is a 409, not a stray delete.
  const deleted = await prisma.invoice.deleteMany({ where: { id, status: "DRAFT" } });
  if (deleted.count === 0) {
    return NextResponse.json(
      { error: "Invoice can no longer be deleted (status changed concurrently)" },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
