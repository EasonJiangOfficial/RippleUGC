/**
 * POST /api/admin/invoices/[id]/mark-paid — record payment on an ISSUED
 * invoice. Not idempotent by design: a second call on an already-PAID
 * invoice 409s (a real double-click bug should surface, not be silently
 * absorbed) rather than a no-op.
 *
 * Concurrency: two concurrent mark-paid calls must not both see 200. The
 * ISSUED->PAID transition is a CAS (updateMany where status="ISSUED" AND
 * s3Path is not null) — only the request that actually flips the row gets the
 * 200; the loser 409s.
 *
 * Finalization guard: the CAS additionally requires s3Path IS NOT NULL, so a
 * payment can only ever be recorded against a FULLY-FINALIZED invoice — never an
 * in-flight ISSUING row (which has no frozen PDF yet) that could still fail its
 * upload. ISSUED is only reached by the issue() finalize CAS that writes s3Path in
 * the same update, so this predicate is normally redundant, but it closes the race
 * where the pre-read saw a stale finalized snapshot.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { assertMarkPayable } from "@/lib/invoice/invoice-service";
import { serializeInvoice } from "@/lib/invoice/invoice-serialize";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;
  const { id } = await params;

  const invoice = await prisma.invoice.findUnique({
    where: { id },
    select: { id: true, status: true, s3Path: true },
  });
  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  const payable = assertMarkPayable(invoice.status, invoice.s3Path);
  if (!payable.ok) {
    return NextResponse.json({ error: payable.error }, { status: 409 });
  }

  const won = await prisma.invoice.updateMany({
    where: { id, status: "ISSUED", s3Path: { not: null } },
    data: { status: "PAID", paidAt: new Date() },
  });
  if (won.count === 0) {
    // Lost the race — the row is no longer a finalized ISSUED (it was voided,
    // already marked paid, or is still finishing issuance) between our read and
    // the CAS.
    return NextResponse.json(
      {
        error:
          "Invoice must be fully issued before it can be marked paid (status changed concurrently)",
      },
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
