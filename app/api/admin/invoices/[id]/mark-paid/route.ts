/**
 * POST /api/admin/invoices/[id]/mark-paid — record payment on an ISSUED
 * invoice. Not idempotent by design: a second call on an already-PAID
 * invoice 409s (a real double-click bug should surface, not be silently
 * absorbed) rather than a no-op.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { assertMarkPayable } from "@/lib/invoice/invoice-service";
import { serializeInvoice } from "@/lib/invoice/invoice-serialize";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;

  const invoice = await prisma.invoice.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  const payable = assertMarkPayable(invoice.status);
  if (!payable.ok) {
    return NextResponse.json({ error: payable.error }, { status: 409 });
  }

  const updated = await prisma.invoice.update({
    where: { id },
    data: { status: "PAID", paidAt: new Date() },
    include: { lineItems: true },
  });

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}
