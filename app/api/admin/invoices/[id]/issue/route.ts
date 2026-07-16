/**
 * POST /api/admin/invoices/[id]/issue — freeze a DRAFT invoice.
 *
 * Renders the PDF exactly once, uploads it to S3 (invoices/<id>.pdf), and
 * flips the invoice to ISSUED (immutable from then on except mark-paid/void).
 * A DRAFT invoice has no S3 copy — PDFs are rendered on-demand until issue.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { uploadBuffer } from "@/lib/storage";
import { assertIssuable } from "@/lib/invoice/invoice-service";
import { renderInvoicePdf } from "@/lib/invoice/invoice-pdf";
import { invoiceToRenderData, serializeInvoice } from "@/lib/invoice/invoice-serialize";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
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
  const issuable = assertIssuable(invoice.status);
  if (!issuable.ok) {
    return NextResponse.json({ error: issuable.error }, { status: 409 });
  }

  const pdfBytes = await renderInvoicePdf(invoiceToRenderData(invoice));
  const s3Path = `invoices/${invoice.id}.pdf`;
  await uploadBuffer(s3Path, pdfBytes, "application/pdf");

  const updated = await prisma.invoice.update({
    where: { id },
    data: { status: "ISSUED", issuedAt: new Date(), s3Path },
    include: { lineItems: true },
  });

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}
