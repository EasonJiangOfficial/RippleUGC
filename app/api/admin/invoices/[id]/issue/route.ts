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
 * Atomic CAS + authoritative re-read: an initial pre-read (for the 404 /
 * already-issued 409 guards) is taken BEFORE the CAS, so under READ COMMITTED a
 * concurrent PATCH (which edits a still-DRAFT row's fields / line items) can
 * commit between that read and the CAS. We therefore RE-READ the row after
 * winning the DRAFT->ISSUED CAS and render the PDF from that post-CAS snapshot —
 * the frozen S3 copy must match the immutable DB invoice exactly, never a stale
 * pre-CAS snapshot. The CAS and that re-read run inside ONE short transaction:
 * if the re-read is missing or the DB rejects it, throwing inside the tx rolls
 * the CAS back so the row stays DRAFT — we never leave a permanently-ISSUED,
 * s3Path-null orphan that later issue attempts 409 while pdf() silently
 * re-renders the supposedly frozen document. Render + upload stay OUTSIDE the
 * transaction (they take seconds; holding a DB tx open across them would be a
 * mistake) and remain covered by the compensating ISSUED->DRAFT revert below.
 *
 * We are NOT the sole owner of the row during the seconds-long render/upload
 * window: a concurrent void() (ISSUED->VOID) or mark-paid() (ISSUED->PAID) can
 * legitimately transition it. So both post-render writes are CAS'd on status:
 *  - REVERT on render/upload failure is scoped (per attempt) to status:"ISSUED"
 *    AND this request's issuedAt — a plain unconditional revert would resurrect a
 *    VOIDED/PAID invoice into an editable DRAFT, and a status-only revert could,
 *    after a revert attempt commits under an ambiguous DB error, revert a DIFFERENT
 *    request's fresh re-issuance that landed during the backoff. Each revert attempt
 *    is CAS'd and RETRIED (bounded) on a transient DB blip; a resolved updateMany
 *    (even count 0 — a concurrent void/mark-paid, or our own already-committed
 *    revert, legitimately resolved) is terminal. On exhausted retries we emit one
 *    structured error log and ALWAYS rethrow the ORIGINAL render/upload error,
 *    never the revert error, so the caller sees the root cause.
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

// ── Compensating-revert policy (see the render/upload catch below) ──────────
const REVERT_MAX_ATTEMPTS = 3;
const REVERT_BACKOFF_BASE_MS = 50;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compensating revert of a won ISSUED CAS after render/upload fails. Each
 * attempt is CAS'd to status:"ISSUED" AND `issuedAt` — the exact timestamp THIS
 * request wrote when it won the DRAFT->ISSUED CAS — so the revert can only ever
 * undo OUR OWN issuance. Two things this scoping protects against:
 *  1. a concurrent void()/mark-paid() that legitimately advanced the row is
 *     never resurrected into an editable DRAFT (status no longer "ISSUED"); and
 *  2. if a revert attempt COMMITS on the DB but the client observes an ambiguous
 *     connection failure and retries, a concurrent request that re-issues the
 *     now-DRAFT row during the backoff writes a DIFFERENT issuedAt — our retry's
 *     `{ status:"ISSUED", issuedAt }` predicate no longer matches it, so we never
 *     clobber someone else's fresh issuance.
 * A resolved updateMany (even count 0 — a concurrent void/mark-paid, a foreign
 * re-issuance, or our own already-committed revert) is terminal success: there
 * is nothing of ours left to revert. Only a REJECTED revert (transient DB blip)
 * is retried, up to REVERT_MAX_ATTEMPTS with a brief linear backoff. On
 * exhaustion we emit ONE structured console.error (invoice id + the original
 * render/upload error + the final revert error) so an operator can reconcile the
 * stuck ISSUED/s3Path-null row by hand — there is deliberately no alerting or
 * reconciliation infra here. This helper NEVER throws: the caller always
 * rethrows the ORIGINAL render/upload error.
 */
async function revertIssuedToDraft(id: string, issuedAt: Date, originalError: unknown): Promise<void> {
  let lastRevertError: unknown;
  for (let attempt = 1; attempt <= REVERT_MAX_ATTEMPTS; attempt++) {
    try {
      await prisma.invoice.updateMany({
        where: { id, status: "ISSUED", issuedAt },
        data: { status: "DRAFT", issuedAt: null },
      });
      return;
    } catch (revertError) {
      lastRevertError = revertError;
      if (attempt < REVERT_MAX_ATTEMPTS) {
        await delay(REVERT_BACKOFF_BASE_MS * attempt);
      }
    }
  }
  console.error("[invoices/issue] compensating revert ISSUED->DRAFT exhausted retries", {
    invoiceId: id,
    attempts: REVERT_MAX_ATTEMPTS,
    originalError,
    finalRevertError: lastRevertError,
  });
}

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

  // Atomic CAS + authoritative re-read in ONE transaction. Winning the
  // DRAFT->ISSUED CAS and reading back the row we just froze must commit (or
  // roll back) together: if the re-read is missing or the DB rejects it,
  // throwing inside the tx rolls the CAS back so the row stays DRAFT — we never
  // leave a permanently-ISSUED, s3Path-null orphan behind. A count-0 CAS (lost
  // race) returns the "lost" sentinel WITHOUT throwing: nothing flipped, so
  // there is nothing to roll back. Render/upload stay OUTSIDE this tx.
  const outcome = await prisma
    .$transaction(async (tx) => {
      const won = await tx.invoice.updateMany({
        where: { id, status: "DRAFT" },
        data: { status: "ISSUED", issuedAt },
      });
      if (won.count === 0) {
        return { kind: "lost" as const };
      }
      const reread = await tx.invoice.findUnique({
        where: { id },
        include: { lineItems: true },
      });
      if (!reread) {
        // Impossible right after winning the CAS, but if the authoritative
        // re-read is empty we must NOT freeze a PDF from a phantom snapshot.
        // Throw so the CAS rolls back and the row stays editable (DRAFT).
        throw new Error("invoice re-read empty after winning issue CAS");
      }
      return { kind: "won" as const, invoice: reread };
    })
    .catch((error: unknown) => {
      // ANY database cause landed here — a failed CAS, a rejected in-tx re-read,
      // a failed commit, or the deliberate throw on an empty re-read. In every
      // case the tx rolled back: the row is still DRAFT and no render/upload ran.
      // Log the REAL cause exactly once (the previous code swallowed every cause
      // behind a misleading "Invoice not found after issue" message with NO
      // server log, leaving operators blind) and fall through to a generic 500.
      console.error("[invoices/issue] issue transaction failed", { invoiceId: id, error });
      return { kind: "failed" as const };
    });

  if (outcome.kind === "failed") {
    // The CAS / in-tx re-read / commit rejected (cause already logged above). The
    // CAS rolled back with the tx, so the row is still DRAFT and no render/upload
    // has run. Surface a generic 500 — distinct from the lost-CAS 409 below.
    return NextResponse.json({ error: "Failed to issue invoice" }, { status: 500 });
  }
  if (outcome.kind === "lost") {
    // Lost the DRAFT->ISSUED race — another request already flipped this row
    // between our pre-read and the CAS. Don't render/upload; the winner did.
    return NextResponse.json({ error: "Invoice is already issued" }, { status: 409 });
  }
  const fresh = outcome.invoice;

  const s3Path = `invoices/${invoice.id}.pdf`;
  try {
    const pdfBytes = await renderInvoicePdf(invoiceToRenderData(fresh));
    await uploadBuffer(s3Path, pdfBytes, "application/pdf");
  } catch (err) {
    // Compensating revert ISSUED->DRAFT, scoped (per attempt) to status:"ISSUED"
    // AND this request's issuedAt, retried on a transient DB blip. If a concurrent
    // void()/mark-paid() transitioned the row during render/upload — or a foreign
    // request re-issued it with a different issuedAt after an ambiguous revert
    // commit — the CAS matches 0 rows and we must NOT resurrect/clobber it: only
    // our own issuance is reverted. The revert helper never throws; we ALWAYS
    // rethrow the ORIGINAL render/upload error so the caller sees the root cause.
    await revertIssuedToDraft(id, issuedAt, err);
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
