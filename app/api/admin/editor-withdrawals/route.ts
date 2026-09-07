import { getEditorLiabilities } from "@/lib/editor/liabilities";
/**
 * ADMIN-ONLY: the editor-withdrawal queue — WHERE THE OWNER ACTS.
 *
 * Owner, 2026-08-09: *"dont make it automatically then just have it send a
 * notification to my email"*. The email links HERE (`/admin?tab=editors`), and
 * this route is what makes that link honest.
 *
 *   GET  — every request, OPEN ones first (oldest first).
 *   POST — mark one SETTLED ("I PayPal'd this") or CANCELLED.
 *
 * ═══ ⛔ "MARK PAID" DOES NOT PAY ═══════════════════════════════════════════
 * It records that a HUMAN sent the money out of band. No provider is contacted,
 * no payout rail is imported, `sendEditorPayout` gains no caller, and
 * `EDITOR_PAYOUT_ENABLED` is neither read nor changed. The button is a note, not
 * a transfer — the copy on the admin surface says so, because an admin who
 * believes it sends money will not open PayPal.
 *
 * ═══ ⛔ AND IT DOES NOT FLIP THE EARNINGS TO `PAID` ════════════════════════
 * `EditorEarning.status = 'PAID'` means "a provider accepted a send and the row
 * carries its reference" — `EditorEarning_paid_requires_provenance` requires a
 * non-null `payoutProviderId`, and that column is UNIQUE, so ONE hand-made
 * PayPal reference cannot stamp the N earnings a withdrawal covers. What stops
 * the money being requested twice is the SETTLED request staying subtracted
 * from the derived balance forever. See lib/editor/withdrawal.ts's header.
 *
 * ═══ MASKED ADDRESSES ONLY ═════════════════════════════════════════════════
 * The admin table shows `ed****@example.com`. The full address went to the
 * owner's email, which is the surface he actually pays from; putting it in a
 * dashboard as well would widen the disclosure for no added ability.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  cancelEditorWithdrawalRequest,
  editorWithdrawalStatusLabel,
  listEditorWithdrawalRequests,
  settleEditorWithdrawalRequest,
  type AdminEditorWithdrawalRow,
} from "@/lib/editor/withdrawal";
import { notifyEditorWithdrawalOutcome } from "@/lib/editor/withdrawal-notify";

export interface AdminEditorWithdrawalDto {
  id: string;
  editorUserId: string;
  amountCents: number;
  amountCredits: string;
  status: string;
  /**
   * The word the OWNER reads — "Pending" / "Paid" / "Cancelled" (owner
   * 2026-08-14). Derived from  by the SAME function the editor's own
   * route uses, so the two screens cannot end up calling one row two things.
   * The stored value is still ; this is presentation, not state.
   */
  statusLabel: string;
  /** MASKED. Never the real address — that only ever went to the owner's email. */
  payoutMethod?: "PAYPAL" | "WISE";
  paypalEmailMasked: string;
  requestedAt: string;
  settledAt: string | null;
  cancelledAt: string | null;
  editor: { name: string | null; email: string };
}

function toDto(row: AdminEditorWithdrawalRow): AdminEditorWithdrawalDto {
  return {
    id: row.id,
    editorUserId: row.editorUserId,
    amountCents: row.amountCents,
    amountCredits: row.amountCredits,
    status: row.status,
    statusLabel: editorWithdrawalStatusLabel(row.status),
    payoutMethod: row.payoutMethod ?? "PAYPAL",
    paypalEmailMasked: row.paypalEmailMasked,
    requestedAt: row.requestedAt.toISOString(),
    settledAt: row.settledAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    editor: row.editor,
  };
}

async function getHandler() {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const rows = await listEditorWithdrawalRequests();
  return NextResponse.json({ requests: rows.map(toDto), liabilities: await getEditorLiabilities() });
}

const decisionSchema = z.object({
  requestId: z.string().min(1).max(255),
  action: z.enum(["SETTLE", "CANCEL"]),
  /**
   * The owner's own note — a PayPal transaction id, a date, a sentence. Free
   * text BY DESIGN: it is a human's record of a human's action, and pretending
   * it is a structured provider reference would make it look like provenance
   * the row does not have.
   */
  note: z.string().trim().max(500).optional(),
});

async function postHandler(req: Request) {
  // The READ half. BOTH decisions re-check below on `editors.payout` — see there.
  const { userId, error } = await requireAdmin("page:editors");
  if (error) return error;

  const parsed = decisionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "requestId and action (SETTLE|CANCEL) are required" },
      { status: 400 },
    );
  }

  const { requestId, action, note } = parsed.data;

  /**
   * ⚠️ BOTH DECISIONS ARE MONEY DECISIONS, AND CANCEL USED NOT TO BE TREATED AS
   * ONE. SETTLE marks the request paid and emails the editor to say so; there is
   * no undo and no provider call to reverse. CANCEL RELEASES the amount back
   * into the editor's withdrawable balance — which is the direction that can
   * DOUBLE-PAY, because the money can be sent and then restored. It sat on
   * `page:editors`, a grant whose whole point is "let this person see the editor
   * queue", with no payout grant and no actor check at all.
   *
   * So `editors.payout` now gates BOTH. Support that only needs to LOOK at the
   * queue keeps `page:editors` and loses nothing it could safely do.
   */
  const payout = await requireAdmin("editors.payout");
  if (payout.error) return payout.error;

  /**
   * ⛳ THE SELF-CHECK AND THE SETTLE-TIME CEILING BOTH LIVE IN
   * `lib/editor/withdrawal.ts`, NOT HERE — deliberately. `/paid` and this route
   * are two doors onto ONE settle function, and a control written on a surface
   * is a control the other surface does not have. That is exactly how the admin
   * panel came to be missing the four-eyes rule `/paid` has enforced since
   * 2026-08-14. Passing `userId` is this route's whole half of it.
   */
  const result =
    action === "SETTLE"
      ? await settleEditorWithdrawalRequest(requestId, userId!, note ?? null)
      : await cancelEditorWithdrawalRequest(requestId, userId!, note ?? null);

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, refusal: result.refusal },
      {
        status:
          result.refusal === "NOT_FOUND"
            ? 404
            : result.refusal === "SELF_DECISION"
              ? 403
              : 409,
      },
    );
  }

  // ⚠️ BEST-EFFORT, ON PURPOSE. The settle/cancel above already committed —
  // failing this response because the editor's email didn't go out would tell
  // the admin their click failed when the money state already changed, and a
  // retry would just re-hit the CAS and come back NOT_OPEN. See
  // lib/editor/withdrawal-notify.ts's header.
  const editor = await prisma.user
    .findUnique({
      where: { id: result.request.editorUserId },
      select: { name: true, email: true },
    })
    .catch(() => null);
  if (editor?.email) {
    await notifyEditorWithdrawalOutcome({
      requestId: result.request.id,
      editorUserId: result.request.editorUserId,
      editorName: editor.name,
      editorEmail: editor.email,
      amountCents: result.request.amountCents,
      outcome: action === "SETTLE" ? "SETTLED" : "CANCELLED",
      // Read off the resolved row rather than the raw `note` input — this is
      // the TRIMMED value actually persisted (`cancelEditorWithdrawalRequest`
      // trims and stores it, or nulls a blank one), so the email can never say
      // something the row itself does not record.
      cancelReason: result.request.cancelReason,
    }).catch(() => {});
  }

  return NextResponse.json({
    request: {
      id: result.request.id,
      amountCents: result.request.amountCents,
      amountCredits: result.request.amountCredits,
      status: result.request.status,
      payoutMethod: result.request.payoutMethod ?? "PAYPAL",
      paypalEmailMasked: result.request.paypalEmailMasked,
      requestedAt: result.request.requestedAt.toISOString(),
      settledAt: result.request.settledAt?.toISOString() ?? null,
      cancelledAt: result.request.cancelledAt?.toISOString() ?? null,
    },
  });
}

export const GET = routeHandler("admin/editor-withdrawals GET", getHandler);
export const POST = routeHandler("admin/editor-withdrawals POST", postHandler);
