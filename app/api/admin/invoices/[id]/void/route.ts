/**
 * POST /api/admin/invoices/[id]/void — void a DRAFT, ISSUING, or ISSUED invoice.
 * The record is kept (never deleted) but blocks pdf/issue/mark-paid afterwards.
 * Voiding an ISSUING row is the operator's lever to clear a stuck in-flight
 * issuance; the issue() finalize/revert CASs are attempt-scoped so they never
 * resurrect a row voided out from under them.
 *
 * Concurrency: the DRAFT|ISSUING|ISSUED -> VOID transition is a CAS (updateMany
 * where status IN [DRAFT, ISSUING, ISSUED]) so a concurrent void racing another
 * lifecycle call (e.g. mark-paid) can't both "win".
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { assertVoidable } from "@/lib/invoice/invoice-service";
import { serializeInvoice } from "@/lib/invoice/invoice-serialize";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;
  const { id } = await params;

  const invoice = await prisma.invoice.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  const voidable = assertVoidable(invoice.status);
  if (!voidable.ok) {
    return NextResponse.json({ error: voidable.error }, { status: 409 });
  }

  const won = await prisma.invoice.updateMany({
    where: { id, status: { in: ["DRAFT", "ISSUING", "ISSUED"] } },
    data: { status: "VOID" },
  });
  if (won.count === 0) {
    // Lost the race — status changed (e.g. concurrently marked paid) between
    // our read and the CAS.
    return NextResponse.json(
      { error: "Invoice cannot be voided (status changed concurrently)" },
      { status: 409 },
    );
  }

  const updated = await prisma.invoice.findUnique({ where: { id }, include: { lineItems: true } });
  if (!updated) {
    // Should be impossible immediately after a successful CAS, but stay defensive.
    return NextResponse.json({ error: "Invoice not found after update" }, { status: 500 });
  }

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}
