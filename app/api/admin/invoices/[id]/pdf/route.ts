/**
 * GET /api/admin/invoices/[id]/pdf — stream the invoice PDF.
 *
 * DRAFT invoices render on-demand (no S3 copy exists yet). ISSUED/PAID
 * invoices serve the frozen copy uploaded at issue time. VOID invoices are
 * blocked (409) — the design intentionally never serves a voided invoice's
 * PDF, even though the record itself is kept for audit purposes.
 *
 * A post-DRAFT row with s3Path still null (an in-flight ISSUING row, or a stuck
 * row whose issue() finalize never landed) is NOT served by re-rendering — that
 * would hand out a "frozen" document rendered from live, possibly-mutated DB
 * data. It returns an explicit 409 'issuance incomplete' instead.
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
  const servable = assertPdfServable(invoice.status, invoice.s3Path);
  if (!servable.ok) {
    return NextResponse.json({ error: servable.error }, { status: 409 });
  }

  let bytes: Buffer;
  if (invoice.status === "DRAFT") {
    // Preview render on-demand; a DRAFT has no frozen copy.
    bytes = await renderInvoicePdf(invoiceToRenderData(invoice));
  } else if (invoice.s3Path) {
    // ISSUED / PAID: serve the FROZEN copy. Never re-render a supposedly-frozen
    // document (the assertPdfServable guard already rejected a null s3Path here).
    const blob = await downloadFile(invoice.s3Path);
    bytes = Buffer.from(await blob.arrayBuffer());
  } else {
    // Unreachable: assertPdfServable rejects a non-DRAFT row with a null s3Path.
    // Defensive belt-and-suspenders — never fall through to a live re-render.
    return NextResponse.json(
      { error: "Invoice issuance is incomplete: the frozen PDF is not yet available." },
      { status: 409 },
    );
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
