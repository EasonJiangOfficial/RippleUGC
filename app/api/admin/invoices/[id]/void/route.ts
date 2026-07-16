/**
 * POST /api/admin/invoices/[id]/void — void a DRAFT or ISSUED invoice. The
 * record is kept (never deleted) but blocks pdf/issue/mark-paid afterwards.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { assertVoidable } from "@/lib/invoice/invoice-service";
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
  const voidable = assertVoidable(invoice.status);
  if (!voidable.ok) {
    return NextResponse.json({ error: voidable.error }, { status: 409 });
  }

  const updated = await prisma.invoice.update({
    where: { id },
    data: { status: "VOID" },
    include: { lineItems: true },
  });

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}
