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

export async function GET(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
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
  const auth = await requireAdmin();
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

  const updated = await prisma.$transaction(async (tx) => {
    await tx.invoiceLineItem.deleteMany({ where: { invoiceId: id } });
    return tx.invoice.update({
      where: { id },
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

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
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

  await prisma.invoice.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
