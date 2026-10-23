/**
 * POST /api/admin/invoices/[id]/issue — freeze a DRAFT invoice.
 *
 * Renders the PDF exactly once, uploads it to S3 (invoices/<id>.pdf), and
 * flips the invoice to ISSUED (immutable from then on except mark-paid/void).
 * A DRAFT invoice has no S3 copy — PDFs are rendered on-demand until issue.
 *
 * ── Why an explicit ISSUING state (the structural fix) ──────────────────────
 * Render + upload take seconds and MUST happen outside any DB transaction. The
 * old machine flipped DRAFT->ISSUED (with issuedAt) BEFORE that work, so there
 * was a window where status=ISSUED but s3Path=null, and compensation had to
 * INFER ownership from the issuedAt timestamp. That leaked four ways: an
 * ambiguous commit left a stuck ISSUED/s3Path-null row (F1); mark-paid could
 * finalize an in-flight issuance (F2); an unguarded post-upload s3Path write
 * could silently fail (F3); and a same-millisecond issuedAt was not a
 * collision-proof ownership token (F4).
 *
 * The machine now OWNS the in-flight state instead of inferring it:
 *   DRAFT --(CAS, mint issuanceAttemptId)--> ISSUING   [in one tx, + re-read]
 *   ...render + upload OUTSIDE the tx...
 *   ISSUING --(CAS on {status:ISSUING, issuanceAttemptId}, write s3Path)--> ISSUED
 *
 * Every compensating / finalizing write is CAS'd to {status:"ISSUING",
 * issuanceAttemptId} — the fresh uuid THIS request minted when it won the
 * DRAFT->ISSUING CAS — so it can only ever act on our OWN in-flight issuance:
 *  - it never resurrects a row a concurrent void()/mark-paid() legitimately
 *    advanced, and
 *  - it never clobbers a DIFFERENT request's issuance (collision-proof where a
 *    same-millisecond issuedAt was not — closes F4).
 *
 * Because ISSUED is only ever reached by the finalize CAS that writes s3Path in
 * the SAME update, an ISSUED (or later PAID) row ALWAYS has a frozen PDF, and an
 * ISSUING row NEVER does. mark-paid and the pdf route rely on that invariant.
 */
import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { uploadBuffer } from "@/lib/storage";
import { assertIssuable } from "@/lib/invoice/invoice-service";
import { renderInvoicePdf } from "@/lib/invoice/invoice-pdf";
import { invoiceToRenderData, serializeInvoice } from "@/lib/invoice/invoice-serialize";

type Params = { params: Promise<{ id: string }> };

// ── Bounded-retry policy for the ISSUING-scoped compensating/finalizing CASs ──
const CAS_MAX_ATTEMPTS = 3;
const CAS_BACKOFF_BASE_MS = 50;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The interactive transaction client passed to prisma.$transaction's callback.
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// ── Settling-read tx bounds ─────────────────────────────────────────────────
// The id-only FOR UPDATE row lock may briefly WAIT on a concurrent in-flight
// writer (that is the whole point — see settledInvoiceTx), so give the tx more
// headroom than Prisma's 5s default and a real maxWait to acquire a pool conn.
const SETTLE_TX_TIMEOUT_MS = 10_000;
const SETTLE_TX_MAXWAIT_MS = 5_000;

type SettledRead<T> = { kind: "read"; row: T } | { kind: "failed"; error: unknown };

/**
 * Run `reader` inside a bounded-retry interactive transaction that FIRST takes an
 * id-only row lock: `SELECT "id" FROM "Invoice" WHERE "id" = <id> FOR UPDATE`.
 *
 * ── Why an id-only FOR UPDATE, not a plain read (F1/F2) ─────────────────────
 * Under READ COMMITTED a plain read does NOT wait for a concurrent uncommitted
 * writer, and a status-scoped UPDATE only locks rows it already FINDS as targets
 * — while a competing start/finalize tx is uncommitted the visible row still
 * carries the PRE-image (e.g. DRAFT, no token), so a status/token-predicated
 * write matches 0 rows and returns WITHOUT waiting. The id-only predicate matches
 * the row's pre-image regardless of status/token, so FOR UPDATE BLOCKS until any
 * in-flight writer on this row commits or rolls back; the reader then observes the
 * SETTLED row — the only read that is authoritative after an ambiguous rejection.
 *
 * Retried on a transient tx REJECTION (mirrors the CAS helpers). Returns
 * { kind:"failed" } after CAS_MAX_ATTEMPTS so the caller logs + 500s rather than
 * branching on an un-settled snapshot. Retrying is safe for a writing reader too:
 * the settled read reflects committed truth, so a revert that already landed is a
 * no-op on retry.
 */
async function settledInvoiceTx<T>(id: string, reader: (tx: Tx) => Promise<T>): Promise<SettledRead<T>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CAS_MAX_ATTEMPTS; attempt++) {
    try {
      const row = await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE`;
          return reader(tx);
        },
        { timeout: SETTLE_TX_TIMEOUT_MS, maxWait: SETTLE_TX_MAXWAIT_MS },
      );
      return { kind: "read", row };
    } catch (error) {
      lastError = error;
      if (attempt < CAS_MAX_ATTEMPTS) {
        await delay(CAS_BACKOFF_BASE_MS * attempt);
      }
    }
  }
  return { kind: "failed", error: lastError };
}

/**
 * Compensating revert of a won ISSUING CAS after a render/upload failure. Each
 * attempt is CAS'd to {status:"ISSUING",
 * issuanceAttemptId} so it can ONLY undo THIS request's own in-flight issuance:
 *  1. a concurrent void()/mark-paid() that legitimately advanced the row is never
 *     resurrected into an editable DRAFT (status no longer "ISSUING"); and
 *  2. if a revert attempt COMMITS but the client observes an ambiguous connection
 *     failure and retries, a concurrent request that re-issues the now-DRAFT row
 *     during the backoff writes a DIFFERENT issuanceAttemptId — our retry's
 *     predicate no longer matches it, so we never clobber someone else's issuance.
 * A resolved updateMany (even count 0 — a concurrent void/mark-paid, a foreign
 * re-issuance, or our own already-committed revert) is terminal success. Only a
 * REJECTED revert (transient DB blip) is retried, up to CAS_MAX_ATTEMPTS. On
 * exhaustion we emit ONE structured console.error so an operator can reconcile the
 * stuck ISSUING/s3Path-null row by hand. This helper NEVER throws. It returns the
 * resolved updateMany count (count 1 undid OUR committed CAS, count 0 matched
 * nothing), or "exhausted" when every retry rejected. (The ambiguous-start path no
 * longer uses this helper — it settles under a FOR UPDATE lock; see
 * reconcileAmbiguousStart. This revert remains the render/upload-failure compensation.)
 */
type RevertResult = { kind: "resolved"; count: number } | { kind: "exhausted" };

async function revertIssuingToDraft(
  id: string,
  attemptId: string,
  originalError: unknown,
): Promise<RevertResult> {
  let lastRevertError: unknown;
  for (let attempt = 1; attempt <= CAS_MAX_ATTEMPTS; attempt++) {
    try {
      const reverted = await prisma.invoice.updateMany({
        where: { id, status: "ISSUING", issuanceAttemptId: attemptId },
        data: { status: "DRAFT", issuedAt: null, issuanceAttemptId: null },
      });
      return { kind: "resolved", count: reverted.count };
    } catch (revertError) {
      lastRevertError = revertError;
      if (attempt < CAS_MAX_ATTEMPTS) {
        await delay(CAS_BACKOFF_BASE_MS * attempt);
      }
    }
  }
  console.error("[invoices/issue] compensating revert ISSUING->DRAFT exhausted retries", {
    invoiceId: id,
    attemptId,
    attempts: CAS_MAX_ATTEMPTS,
    originalError,
    finalRevertError: lastRevertError,
  });
  return { kind: "exhausted" };
}

type FinalizeResult =
  | { kind: "resolved"; count: number }
  | { kind: "exhausted" };

/**
 * Finalize ISSUING->ISSUED, writing the frozen s3Path in the SAME update, CAS'd
 * to {status:"ISSUING", issuanceAttemptId}. Bounded-retried on a transient DB
 * REJECTION (mirrors the revert helper — closes F3: an unguarded single write
 * could silently drop the s3Path, leaving an ISSUED/PAID row with no frozen PDF).
 * A resolved updateMany (count 0 or 1) is terminal — the caller inspects the count
 * and, on 0, re-reads to branch on the ACTUAL state (never assumes). On exhausted
 * retries we emit ONE structured error log ({ invoiceId, attemptId, s3Path }); the
 * row stays ISSUING — explicitly repairable (surfaced by the pdf route's
 * incomplete error), never silently ISSUED-without-a-PDF.
 */
async function finalizeIssued(id: string, attemptId: string, s3Path: string): Promise<FinalizeResult> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CAS_MAX_ATTEMPTS; attempt++) {
    try {
      const won = await prisma.invoice.updateMany({
        where: { id, status: "ISSUING", issuanceAttemptId: attemptId },
        data: { status: "ISSUED", s3Path },
      });
      return { kind: "resolved", count: won.count };
    } catch (finalizeError) {
      lastError = finalizeError;
      if (attempt < CAS_MAX_ATTEMPTS) {
        await delay(CAS_BACKOFF_BASE_MS * attempt);
      }
    }
  }
  console.error("[invoices/issue] finalize ISSUING->ISSUED exhausted retries", {
    invoiceId: id,
    attemptId,
    s3Path,
    attempts: CAS_MAX_ATTEMPTS,
    finalError: lastError,
  });
  return { kind: "exhausted" };
}

/**
 * Reconcile after the start tx (DRAFT->ISSUING CAS + authoritative re-read)
 * REJECTED. The rejection is AMBIGUOUS — Postgres may have committed the CAS
 * before the client saw a connection failure — so we must NOT assume rollback
 * (that assumption is exactly F1).
 *
 * ── Why a SETTLING FOR UPDATE read, then a token-scoped revert (F1) ─────────
 * Under READ COMMITTED neither a plain read NOR a status-scoped write waits for a
 * still-committing start tx: while it is uncommitted the visible row is DRAFT with
 * no token, so a {status:"ISSUING", attemptId} write matches 0 rows and returns
 * WITHOUT waiting — a DRAFT read (or a count-0 write) is NOT proof of rollback, and
 * the row could then commit ISSUING and be left stuck. We instead take an id-only
 * FOR UPDATE row lock (settledInvoiceTx) which DOES block on the in-flight writer;
 * only after it settles do we read the row IN THE SAME TX and conditionally revert:
 *  - settled ISSUING carrying OUR token -> the CAS committed; revert it to DRAFT
 *    under the same lock (no writer can slip between the settled read and revert).
 *  - settled DRAFT / gone            -> genuinely rolled back; nothing stuck.
 *  - settled ISSUED/PAID/VOID or a FOREIGN-token ISSUING -> not ours; log + 500.
 * Every terminal path is 500 (issuance failed); the reconciler never returns a row.
 */
async function reconcileAmbiguousStart(
  id: string,
  attemptId: string,
  originalError: unknown,
): Promise<NextResponse> {
  const settled = await settledInvoiceTx(id, async (tx) => {
    const row = await tx.invoice.findUnique({
      where: { id },
      select: { status: true, issuanceAttemptId: true },
    });
    if (row && row.status === "ISSUING" && row.issuanceAttemptId === attemptId) {
      // Our DRAFT->ISSUING CAS committed despite the client seeing a rejection.
      // Revert it token-scoped, under the SAME lock so no concurrent writer can
      // slip between this settled read and the revert.
      await tx.invoice.updateMany({
        where: { id, status: "ISSUING", issuanceAttemptId: attemptId },
        data: { status: "DRAFT", issuedAt: null, issuanceAttemptId: null },
      });
      return { reverted: true as const, status: row.status };
    }
    return { reverted: false as const, status: row ? row.status : null };
  });

  if (settled.kind === "failed") {
    // Every settling attempt rejected — we could not authoritatively settle the
    // row. Emit ONE structured log so an operator can reconcile a possibly-stuck
    // ISSUING/s3Path-null row by hand, then surface the failure.
    console.error("[invoices/issue] ambiguous-start settle+revert exhausted retries", {
      invoiceId: id,
      attemptId,
      attempts: CAS_MAX_ATTEMPTS,
      originalError,
      finalError: settled.error,
    });
    return NextResponse.json({ error: "Failed to issue invoice" }, { status: 500 });
  }

  if (settled.row.reverted) {
    // The CAS committed and we undid it (row now DRAFT) — nothing left stuck.
    return NextResponse.json({ error: "Failed to issue invoice" }, { status: 500 });
  }
  const status = settled.row.status;
  if (status === null || status === "DRAFT") {
    // The tx genuinely rolled back (or the row is gone) — nothing stuck.
    return NextResponse.json({ error: "Failed to issue invoice" }, { status: 500 });
  }
  // ISSUED / PAID / VOID, or an ISSUING carrying a DIFFERENT attempt token: not ours
  // to touch. Record it so an operator can inspect / reconcile the unexpected state.
  console.error("[invoices/issue] ambiguous-start reconcile found an unexpected state", {
    invoiceId: id,
    attemptId,
    actualStatus: status,
  });
  return NextResponse.json({ error: "Failed to issue invoice" }, { status: 500 });
}

/**
 * Shared finalization reconciler for the two paths where the finalize CAS did not
 * cleanly report count 1: an ambiguous EXHAUSTION (its last attempt may have
 * committed before the client saw a rejection — R7-2a) and a resolved count 0 (a
 * concurrent transition moved the row out from under us). Both must re-read and
 * branch on the ACTUAL row — a matching s3Path alone is NOT proof WE own it, so we
 * confirm the per-attempt issuanceAttemptId too (R7-2b).
 *
 * Acceptance table (attemptId = our token, s3Path = our frozen path):
 *   ISSUED|PAID + attemptId ours + s3Path ours  -> SUCCESS 200 (our write landed; a
 *                                                   mark-paid may have advanced it)
 *   VOID                                         -> 409 + the authoritative VOID row
 *                                                   (F3: authoritative loss; a 2xx
 *                                                   would read as issuance success)
 *   s3Path ours + attemptId FOREIGN              -> 500 (foreign issuance; log)
 *   ISSUING + attemptId ours                     -> 500 (stuck; finalize already logged)
 *   anything else                                -> 500 (unexpected; log)
 */
async function reconcileFinalization(
  id: string,
  attemptId: string,
  s3Path: string,
): Promise<NextResponse> {
  // Settle first (F2): after an exhausted/count-0 finalize the last CAS may still
  // be committing under READ COMMITTED, so a plain read can observe a stale ISSUING
  // and 500 falsely. The id-only FOR UPDATE lock waits for that commit; only the
  // settled row drives the ownership/status matrix below.
  const settled = await settledInvoiceTx(id, (tx) =>
    tx.invoice.findUnique({ where: { id }, include: { lineItems: true } }),
  );
  if (settled.kind === "failed") {
    console.error("[invoices/issue] finalize reconcile settled re-read failed", {
      invoiceId: id,
      attemptId,
      s3Path,
      rereadError: settled.error,
    });
    return NextResponse.json({ error: "Failed to finalize invoice issuance" }, { status: 500 });
  }
  const current = settled.row;
  if (!current) {
    // The row is gone after issue — unexpected. Log it (the null branch previously
    // 500'd silently) so an operator can reconcile the orphaned S3 object.
    console.error("[invoices/issue] finalize reconcile found no invoice after issue", {
      invoiceId: id,
      attemptId,
      s3Path,
    });
    return NextResponse.json({ error: "Invoice not found after issue" }, { status: 500 });
  }
  if (
    current.issuanceAttemptId === attemptId &&
    current.s3Path === s3Path &&
    (current.status === "ISSUED" || current.status === "PAID")
  ) {
    // Our own finalize write landed (ISSUED), or a mark-paid legitimately advanced
    // our frozen invoice to PAID after it — either way the frozen PDF is ours.
    return NextResponse.json({ invoice: serializeInvoice(current) });
  }
  if (current.status === "VOID") {
    // A concurrent void() superseded the in-flight issuance. Authoritative LOSS:
    // a 2xx would tell the client issuance SUCCEEDED (AdminInvoicesTab keys on
    // res.ok), so return 409 (F3) with the authoritative VOID invoice so the client
    // reconciles its row to VOID. Never resurrect it. The uploaded S3 object is
    // orphaned but never served (VOID pdf is blocked).
    return NextResponse.json({ invoice: serializeInvoice(current) }, { status: 409 });
  }
  if (current.s3Path === s3Path && current.issuanceAttemptId !== attemptId) {
    // Our frozen path is present but a DIFFERENT issuance owns the row: never claim
    // success on someone else's money document.
    console.error("[invoices/issue] finalize reconcile found a foreign issuance at our path", {
      invoiceId: id,
      attemptId,
      actualStatus: current.status,
      actualAttemptId: current.issuanceAttemptId,
    });
    return NextResponse.json({ error: "Failed to finalize invoice issuance" }, { status: 500 });
  }
  if (current.status === "ISSUING" && current.issuanceAttemptId === attemptId) {
    // Our row is still ISSUING after exhausted finalize retries — stuck but
    // repairable (the pdf route surfaces 'issuance incomplete'). finalizeIssued
    // already emitted the structured exhaustion log for an operator; don't double-log.
    return NextResponse.json({ error: "Failed to finalize invoice issuance" }, { status: 500 });
  }
  // DRAFT (reverted out from under us), a foreign ISSUING, or a PAID/ISSUED row we
  // did not freeze: unexpected. Record it and surface a 500 rather than pretend.
  console.error("[invoices/issue] finalize reconcile found an unexpected state", {
    invoiceId: id,
    attemptId,
    actualStatus: current.status,
    actualAttemptId: current.issuanceAttemptId,
  });
  return NextResponse.json({ error: "Failed to finalize invoice issuance" }, { status: 500 });
}

export async function POST(_req: NextRequest, { params }: Params) {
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
  const issuable = assertIssuable(invoice.status);
  if (!issuable.ok) {
    // A concurrent void() may have advanced this row to VOID between the client's
    // last render and this request. Carry the authoritative serialized row alongside
    // the 409 (invoice already includes lineItems) so the client reconciles its stale
    // DRAFT to VOID through the SAME validated path as the finalize-loss 409. Other
    // non-DRAFT statuses (already ISSUED / ISSUING / PAID) stay a plain-error 409 —
    // the client only reconciles a VOID body.
    if (invoice.status === "VOID") {
      return NextResponse.json({ invoice: serializeInvoice(invoice) }, { status: 409 });
    }
    return NextResponse.json({ error: issuable.error }, { status: 409 });
  }

  const issuedAt = new Date();
  const attemptId = randomUUID();

  // Atomic DRAFT->ISSUING CAS + authoritative re-read in ONE transaction. Winning
  // the CAS (minting our attempt token) and reading back the row we just moved to
  // ISSUING must commit (or roll back) together: if the re-read is missing or the
  // DB rejects it, throwing inside the tx rolls the CAS back so the row stays
  // DRAFT. A count-0 CAS (lost race) returns the "lost" sentinel WITHOUT throwing.
  // Render/upload stay OUTSIDE this tx and finalize the row ISSUING->ISSUED below.
  const outcome = await prisma
    .$transaction(async (tx) => {
      const won = await tx.invoice.updateMany({
        where: { id, status: "DRAFT" },
        data: { status: "ISSUING", issuedAt, issuanceAttemptId: attemptId },
      });
      if (won.count === 0) {
        return { kind: "lost" as const };
      }
      const reread = await tx.invoice.findUnique({
        where: { id },
        include: { lineItems: true },
      });
      if (!reread) {
        // Impossible right after winning the CAS, but if the authoritative re-read
        // is empty we must NOT freeze a PDF from a phantom snapshot. Throw so the
        // CAS rolls back and the row stays editable (DRAFT).
        throw new Error("invoice re-read empty after winning issue CAS");
      }
      return { kind: "won" as const, invoice: reread };
    })
    .catch((error: unknown) => {
      // The tx REJECTED. This is AMBIGUOUS: the DRAFT->ISSUING CAS may have
      // committed before the client saw the failure. Do NOT assume rollback (F1).
      // Log the real cause once, then reconcile by attempt token below.
      console.error("[invoices/issue] issue transaction failed", { invoiceId: id, error });
      return { kind: "failed" as const, error };
    });

  if (outcome.kind === "failed") {
    return reconcileAmbiguousStart(id, attemptId, outcome.error);
  }
  if (outcome.kind === "lost") {
    // Lost the DRAFT->ISSUING race — another request already moved this row past
    // DRAFT between our pre-read and the CAS. Don't render/upload; the winner did.
    // The winner may still be ISSUING (not yet ISSUED), so 'already issued' would be
    // inaccurate — report the accurate 'no longer a draft' instead.
    return NextResponse.json(
      { error: "Invoice is no longer a draft (issuance in progress or complete)" },
      { status: 409 },
    );
  }
  const fresh = outcome.invoice;

  const s3Path = `invoices/${invoice.id}.pdf`;
  try {
    const pdfBytes = await renderInvoicePdf(invoiceToRenderData(fresh));
    await uploadBuffer(s3Path, pdfBytes, "application/pdf");
  } catch (err) {
    // Render/upload failed. Compensating revert ISSUING->DRAFT, scoped (per
    // attempt) to {status:"ISSUING", issuanceAttemptId} and bounded-retried. If a
    // concurrent void()/mark-paid() transitioned the row — or a foreign request
    // re-issued it with a different attempt token — the CAS matches 0 rows and we
    // must NOT resurrect/clobber it. The revert helper never throws; we ALWAYS
    // rethrow the ORIGINAL render/upload error so the caller sees the root cause.
    await revertIssuingToDraft(id, attemptId, err);
    throw err;
  }

  // Finalize ISSUING->ISSUED, writing the frozen s3Path atomically (bounded
  // retries — F3). Inspect the count; on 0 re-read and branch on the ACTUAL state.
  const finalize = await finalizeIssued(id, attemptId, s3Path);
  if (finalize.kind === "exhausted") {
    // The finalize CAS never RESOLVED cleanly (a transient rejection on every
    // attempt). Its final attempt may nonetheless have COMMITTED before the client
    // saw the rejection (R7-2a), so we must NOT declare exhaustion blind — reconcile
    // against the actual row first. The exhaustion log was already emitted above.
    return reconcileFinalization(id, attemptId, s3Path);
  }

  if (finalize.count === 1) {
    // We finalized the row to ISSUED (a concurrent mark-paid/void may since have
    // legitimately advanced it — the re-read reflects reality either way).
    const current = await prisma.invoice.findUnique({
      where: { id },
      include: { lineItems: true },
    });
    if (!current) {
      return NextResponse.json({ error: "Invoice not found after issue" }, { status: 500 });
    }
    if (current.status === "VOID") {
      // Our finalize landed ISSUED, but a concurrent void() advanced the row before
      // this re-read. A VOID re-read must NOT return 200 (F3) — surface the
      // authoritative loss as 409 with the VOID invoice so the client reconciles.
      return NextResponse.json({ invoice: serializeInvoice(current) }, { status: 409 });
    }
    if (current.status === "ISSUED" || current.status === "PAID") {
      // The ONLY success terminals after a count-1 finalize: our own ISSUED write, or
      // a concurrent mark-paid that legitimately advanced our frozen row to PAID.
      return NextResponse.json({ invoice: serializeInvoice(current) });
    }
    // Explicit allowlist (not a silent fall-through): we won the ISSUING->ISSUED CAS
    // (count===1) yet the re-read is neither ISSUED/PAID nor VOID. That is impossible
    // under the current lifecycle — a future transition or manual data corruption
    // could produce it (e.g. a revert to DRAFT/ISSUING). Never report issuance success
    // on an unrecognized status: log for an operator and return a structured 500.
    console.error("[invoices/issue] finalize count-1 re-read found an unexpected status", {
      invoiceId: id,
      attemptId,
      actualStatus: current.status,
    });
    return NextResponse.json({ error: "Failed to finalize invoice issuance" }, { status: 500 });
  }

  // finalize.count === 0: the CAS matched nothing — the row is no longer our
  // ISSUING. Reconcile on the ACTUAL re-read state; never assume.
  return reconcileFinalization(id, attemptId, s3Path);
}
