/**
 * GET /api/admin/invoices/[id]/pdf — stream the invoice PDF.
 *
 * DRAFT invoices render on-demand (no S3 copy exists yet). ISSUED/PAID
 * invoices serve the frozen copy uploaded at issue time. VOID invoices are
 * blocked (409) — the design intentionally never serves a voided invoice's
 * PDF, even though the record itself is kept for audit purposes.
 *
 * Must run on the Node runtime (resvg/pdf-lib are native/Node-only) and
 * never be statically optimized (invoice data changes per request).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { downloadFile } from "@/lib/storage";
import { assertPdfServable } from "@/lib/invoice/invoice-service";
import { renderInvoicePdf } from "@/lib/invoice/invoice-pdf";
import { invoiceToRenderData } from "@/lib/invoice/invoice-serialize";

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
  const servable = assertPdfServable(invoice.status);
  if (!servable.ok) {
    return NextResponse.json({ error: servable.error }, { status: 409 });
  }

  let bytes: Buffer;
  if (invoice.s3Path) {
    const blob = await downloadFile(invoice.s3Path);
    bytes = Buffer.from(await blob.arrayBuffer());
  } else {
    bytes = await renderInvoicePdf(invoiceToRenderData(invoice));
  }

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${invoice.invoiceNumber}.pdf"`,
      "Content-Length": String(bytes.length),
    },
  });
}
