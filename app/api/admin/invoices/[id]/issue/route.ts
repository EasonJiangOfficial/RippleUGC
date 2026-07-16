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
 * null until the upload lands.
 *
 * Authoritative snapshot: the :37 pre-read is taken BEFORE the CAS, so under
 * READ COMMITTED a concurrent PATCH (which edits a still-DRAFT row's fields /
 * line items) can commit between that read and the CAS. We therefore RE-READ
 * the row after winning the DRAFT->ISSUED CAS and render the PDF from that
 * post-CAS snapshot — the frozen S3 copy must match the immutable DB invoice
 * exactly, never a stale pre-CAS snapshot.
 *
 * We are NOT the sole owner of the row during the seconds-long render/upload
 * window: a concurrent void() (ISSUED->VOID) or mark-paid() (ISSUED->PAID) can
 * legitimately transition it. So both post-render writes are CAS'd on status:
 *  - REVERT on render/upload failure is scoped to status:"ISSUED" only — a
 *    plain unconditional revert would resurrect a VOIDED/PAID invoice into an
 *    editable DRAFT. The revert can itself reject (DB blip); if it does we log
 *    it but ALWAYS rethrow the ORIGINAL render/upload error, never the revert
 *    error, so the caller sees the root cause regardless.
 *  - The post-upload s3Path write is CAS'd to status IN ("ISSUED","PAID"): a
 *    mark-paid() may have advanced the row ISSUED->PAID during the upload
 *    window, and a PAID invoice is still an immutable money document that MUST
 *    keep its frozen PDF. Only VOID is excluded (a voided invoice's PDF is
 *    never served anyway).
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

  // Re-read AFTER winning the CAS: the :37 pre-read can be stale if a
  // concurrent PATCH committed new fields/line items on the still-DRAFT row
  // before we flipped it. Render from this authoritative post-CAS snapshot so
  // the frozen S3 PDF matches the immutable DB invoice exactly.
  const fresh = await prisma.invoice.findUnique({
    where: { id },
    include: { lineItems: true },
  });
  if (!fresh) {
    // Should be impossible immediately after winning the CAS, but stay defensive.
    return NextResponse.json({ error: "Invoice not found after issue" }, { status: 500 });
  }

  const s3Path = `invoices/${invoice.id}.pdf`;
  try {
    const pdfBytes = await renderInvoicePdf(invoiceToRenderData(fresh));
    await uploadBuffer(s3Path, pdfBytes, "application/pdf");
  } catch (err) {
    // Revert ISSUED->DRAFT, but ONLY if we still hold the ISSUED row. If a
    // concurrent void()/mark-paid() transitioned it during render/upload,
    // count === 0 and we must NOT resurrect it into an editable DRAFT — the
    // other transition legitimately won. The revert itself can reject (DB
    // blip); wrap it so we ALWAYS rethrow the ORIGINAL render/upload error,
    // never the revert error — the caller must see the root cause regardless.
    try {
      await prisma.invoice.updateMany({
        where: { id, status: "ISSUED" },
        data: { status: "DRAFT", issuedAt: null },
      });
    } catch (revertErr) {
      console.error(
        "[invoices/issue] revert ISSUED->DRAFT failed after render/upload error:",
        revertErr,
      );
    }
    throw err;
  }

  // Record the frozen PDF path, CAS'd to status IN ("ISSUED","PAID"): a
  // mark-paid() may have legitimately advanced the row ISSUED->PAID during the
  // upload window, and a PAID invoice is still an immutable money document that
  // MUST keep its frozen PDF. VOID stays excluded (its PDF is never served).
  // Read the current row back either way.
  await prisma.invoice.updateMany({
    where: { id, status: { in: ["ISSUED", "PAID"] } },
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
