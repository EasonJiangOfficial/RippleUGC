/**
 * GET  /api/admin/invoices — list invoices, optionally filtered by brand/status.
 * POST /api/admin/invoices — create a DRAFT invoice.
 *
 * New offline-payment invoicing system — separate from the existing Stripe
 * invoice flow (app/api/admin/brand-billing/invoice/route.ts, untouched).
 * Design contract: docs/maps/invoice-design-spec.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type InvoiceStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { toDecimal } from "@/lib/money";
import {
  InvoiceTotalOverflowError,
  computeInvoiceTotals,
  defaultPaymentMethods,
  invoiceInputSchema,
  normalizeStructureFields,
} from "@/lib/invoice/invoice-service";
import { nextInvoiceNumberForYear } from "@/lib/invoice/invoice-number";
import { serializeInvoice } from "@/lib/invoice/invoice-serialize";

const MAX_NUMBER_ATTEMPTS = 5;

export async function GET(req: NextRequest) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const brandId = searchParams.get("brandId");
  const status = searchParams.get("status");

  const VALID_STATUSES: readonly InvoiceStatus[] = ["DRAFT", "ISSUING", "ISSUED", "PAID", "VOID"];

  const where: Prisma.InvoiceWhereInput = {};
  if (brandId) where.brandId = brandId;
  if (status && (VALID_STATUSES as readonly string[]).includes(status)) {
    where.status = status as InvoiceStatus;
  }

  const invoices = await prisma.invoice.findMany({
    where,
    include: { lineItems: true },
    orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }],
  });

  return NextResponse.json({
    invoices: invoices.map((inv) => serializeInvoice(inv)),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;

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

  const brand = await prisma.user.findUnique({
    where: { id: input.brandId },
    select: { id: true, role: true },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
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
  const year = input.invoiceDate.getUTCFullYear();

  let created;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_NUMBER_ATTEMPTS; attempt++) {
    try {
      created = await prisma.$transaction(async (tx) => {
        const invoiceNumber = await nextInvoiceNumberForYear(tx, year);
        return tx.invoice.create({
          data: {
            invoiceNumber,
            brandId: input.brandId,
            status: "DRAFT",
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
            createdBy: auth.userId ?? "",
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
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        continue; // number collision — retry with a freshly-read next number
      }
      throw err;
    }
  }

  if (!created) {
    console.error("[admin/invoices] failed to allocate an invoice number after retries", lastError);
    return NextResponse.json(
      { error: "Failed to allocate an invoice number. Please retry" },
      { status: 409 },
    );
  }

  return NextResponse.json({ invoice: serializeInvoice(created) }, { status: 201 });
}
