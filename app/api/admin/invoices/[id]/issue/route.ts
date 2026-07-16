/**
 * POST /api/admin/invoices/[id]/issue — freeze a DRAFT invoice.
 *
 * Renders the PDF exactly once, uploads it to S3 (invoices/<id>.pdf), and
 * flips the invoice to ISSUED (immutable from then on except mark-paid/void).
 * A DRAFT invoice has no S3 copy — PDFs are rendered on-demand until issue.
 *
 * Concurrency: two admins (or a double-click) hitting issue() at once must
 * not both render/upload. We CAS the DRAFT->ISSUED transition with
 * updateMany({ where: { id, status: "DRAFT" } }) BEFORE doing any
 * rendering/upload work, so only the request that actually flips the row
 * proceeds — the loser 409s immediately without touching S3. s3Path is left
 * null until the upload lands; if render/upload throws after we've already
 * won the CAS, the catch reverts status back to DRAFT — but only via a CAS
 * scoped to status:"ISSUED". We are NOT the sole owner of the row during the
 * seconds-long render/upload window: a concurrent void() (ISSUED->VOID) or
 * mark-paid() (ISSUED->PAID) can legitimately transition it. A plain
 * unconditional revert would resurrect a VOIDED/PAID invoice back into an
 * editable DRAFT — so the revert (and the post-upload s3Path write) are both
 * CAS'd to status:"ISSUED" and no-op when another transition has won.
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

  const issuedAt = new Date();
  const won = await prisma.invoice.updateMany({
    where: { id, status: "DRAFT" },
    data: { status: "ISSUED", issuedAt },
  });
  if (won.count === 0) {
    // Lost the race — another request already flipped this row between our
    // read and the CAS. Don't render/upload; the winner already did.
    return NextResponse.json({ error: "Invoice is already issued" }, { status: 409 });
  }

  const s3Path = `invoices/${invoice.id}.pdf`;
  try {
    const pdfBytes = await renderInvoicePdf(invoiceToRenderData(invoice));
    await uploadBuffer(s3Path, pdfBytes, "application/pdf");
  } catch (err) {
    // Revert ISSUED->DRAFT, but ONLY if we still hold the ISSUED row. If a
    // concurrent void()/mark-paid() transitioned it during render/upload,
    // count === 0 and we must NOT resurrect it into an editable DRAFT — the
    // other transition legitimately won. Surface the original error regardless.
    await prisma.invoice.updateMany({
      where: { id, status: "ISSUED" },
      data: { status: "DRAFT", issuedAt: null },
    });
    throw err;
  }

  // Record the frozen PDF path, again CAS'd to ISSUED: a void()/mark-paid()
  // may have won during the upload window, in which case we don't clobber the
  // new status with a stray s3Path write. Read the current row back either way.
  await prisma.invoice.updateMany({
    where: { id, status: "ISSUED" },
    data: { s3Path },
  });

  const updated = await prisma.invoice.findUnique({
    where: { id },
    include: { lineItems: true },
  });
  if (!updated) {
    // Should be impossible immediately after a successful CAS, but stay defensive.
    return NextResponse.json({ error: "Invoice not found after issue" }, { status: 500 });
  }

  return NextResponse.json({ invoice: serializeInvoice(updated) });
}
