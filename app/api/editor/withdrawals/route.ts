/**
 * /api/editor/withdrawals — AN EDITOR ASKS TO BE PAID.
 *
 * Owner, 2026-08-09: *"dont make it automatically then just have it send a
 * notification to my email, have them input their paypal email though"* and,
 * earlier the same day, *"minimum threshold is 10 credits"*.
 *
 *   GET  — the editor's balance, their shortfall, and their open request.
 *   POST — raise ONE request. The owner is emailed. NOTHING IS SENT.
 *
 * ═══ ⛔ THIS ENDPOINT MOVES NO MONEY ═══════════════════════════════════════
 * It imports no payout rail and no escrow module. `sendEditorPayout`
 * (lib/editor/payout.ts) gains NO caller from this file — it still has exactly
 * the one admin caller it had before, and `EDITOR_PAYOUT_ENABLED` is untouched.
 * POST inserts a row and enqueues an email; that is the entire effect.
 *
 * ═══ SCOPED TO THE SESSION EDITOR ══════════════════════════════════════════
 * `requireEditor()` resolves the acting editor from the SESSION and that id is
 * the only one used. There is no request body on POST at all — nothing a caller
 * sends can change WHO is paid or HOW MUCH (the amount is the derived balance,
 * not a client figure). An editor cannot request a different amount than they
 * have earned, because the amount is never an input.
 *
 * ═══ RATE LIMIT ════════════════════════════════════════════════════════════
 * A modest per-editor cap on POST. It is NOT a money guard — the money guards
 * are the one-open-request-at-a-time unique index and the derived balance — it
 * is an EMAIL guard: the owner's inbox is the notification channel, and an
 * endpoint that can be hammered is an endpoint that can bury the one message
 * that matters. Fails OPEN (`checkRateLimit`'s default) because a Redis blip
 * must not stop an editor being paid, and nothing behind it is irreversible.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor } from "@/lib/editor/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  getEditorWithdrawalSummary,
  requestEditorWithdrawal,
} from "@/lib/editor/withdrawal";
import { notifyOwnerOfWithdrawalRequest } from "@/lib/editor/withdrawal-notify";

/** Five asks an hour is far more than a real editor needs and still a bound. */
const WITHDRAWAL_RATE_LIMIT = { maxRequests: 5, windowSec: 3600 } as const;

function summaryBody(
  summary: Awaited<ReturnType<typeof getEditorWithdrawalSummary>>,
) {
  return {
    availableCents: summary.availableCents,
    availableCredits: summary.availableCredits,
    recordedCents: summary.recordedCents,
    committedCents: summary.committedCents,
    minimumCents: summary.minimumCents,
    shortfallCents: summary.shortfallCents,
    canRequest: summary.canRequest,
    hasDestination: summary.hasDestination,
    // MASKED. The real address never leaves the server except in the owner's
    // notification email.
    paypalEmailMasked: summary.paypalEmailMasked,
    // ⚠️ THE TAX GATE, as PRESENCE ONLY. `usPerson` is a yes/no
    // self-declaration (not PII); `hasTaxForm` says a signed certificate is on
    // file. NO key, NO download, NO byte of the document — see
    // /api/editor/tax-form.
    usPerson: summary.usPerson,
    hasTaxForm: summary.hasTaxForm,
    taxFormLabel: summary.taxFormLabel,
    taxFormFiledAt: summary.taxFormFiledAt?.toISOString() ?? null,
    openRequest: summary.openRequest
      ? {
          id: summary.openRequest.id,
          amountCents: summary.openRequest.amountCents,
          amountCredits: summary.openRequest.amountCredits,
          status: summary.openRequest.status,
          paypalEmailMasked: summary.openRequest.paypalEmailMasked,
          requestedAt: summary.openRequest.requestedAt.toISOString(),
        }
      : null,
  };
}

async function getHandler() {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const summary = await getEditorWithdrawalSummary(userId);
  return NextResponse.json(summaryBody(summary));
}

async function postHandler(req: Request) {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const limit = await checkRateLimit(`editor-withdrawal:${userId}`, {
    ...WITHDRAWAL_RATE_LIMIT,
  });
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error:
          "Too many withdrawal requests. Try again in a little while — your " +
          "balance is not affected.",
        retryAfterSec: limit.retryAfterSec,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }
  // The request body is deliberately never read. See the header.
  void req;

  const result = await requestEditorWithdrawal(userId);
  if (!result.ok) {
    // 409 for "you already asked" (a state conflict); 400 for the three the
    // editor can fix themselves — no destination, no tax form, not enough yet.
    const status = result.refusal === "ALREADY_OPEN" ? 409 : 400;
    return NextResponse.json(
      {
        error: result.error,
        refusal: result.refusal,
        ...summaryBody(result.summary),
      },
      { status },
    );
  }

  // ⚠️ The row is already committed. The email is best-effort ON PURPOSE —
  // failing the response here would tell an editor their request failed when it
  // did not, and their retry would collide with the one-open-at-a-time index.
  // The outcome is REPORTED instead, and the admin queue is the pull-based
  // second path to the same information.
  const editor = await prisma.user
    .findUnique({ where: { id: userId }, select: { name: true, email: true } })
    .catch(() => null);

  const notified = await notifyOwnerOfWithdrawalRequest({
    requestId: result.request.id,
    editorUserId: userId,
    editorName: editor?.name ?? null,
    editorEmail: editor?.email ?? "",
    amountCents: result.request.amountCents,
    requestedAt: result.request.requestedAt,
    paypalEmailCiphertext: result.ownerNotificationCiphertext,
  });

  const summary = await getEditorWithdrawalSummary(userId);
  return NextResponse.json(
    {
      request: {
        id: result.request.id,
        amountCents: result.request.amountCents,
        amountCredits: result.request.amountCredits,
        status: result.request.status,
        paypalEmailMasked: result.request.paypalEmailMasked,
        requestedAt: result.request.requestedAt.toISOString(),
      },
      ownerNotified: notified.notified,
      ...summaryBody(summary),
    },
    { status: 201 },
  );
}

export const GET = withJsonErrorBoundary("editor/withdrawals GET", getHandler);
export const POST = withJsonErrorBoundary("editor/withdrawals POST", postHandler);
