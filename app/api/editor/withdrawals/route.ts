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
 * the only one used. Nothing a caller sends can change WHO is paid.
 *
 * ⚠️ HOW MUCH *IS* NOW AN INPUT (owner 2026-08-14: *"also allow them to choose
 * the amount the editor can withdrawl"*), and that changes the threat model of
 * this handler, so it is stated plainly: `amountCredits` is a CLIENT FIGURE and
 * is treated as one. It is not trusted, it is not clamped, and it is not
 * rounded. It is handed to `requestEditorWithdrawal`, which re-reads the
 * balance from the database and re-checks the floor, the ceiling and the
 * precision on the server before anything is written — the input box on the
 * screen is a convenience, and this route is not where the rules live. An
 * editor still cannot request more than they have earned, because the CEILING
 * is the derived balance and never the posted number.
 *
 * ⚠️ AND IT IS A STRING, NOT A NUMBER. `{"amountCredits":"15.50"}`. JSON parses
 * a bare 15.50 into a float, and this lane refuses to launder one — see
 * `parseWithdrawalAmountCredits`.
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
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { routeHandler } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  editorWithdrawalStatusLabel,
  getEditorWithdrawalSummary,
  requestEditorWithdrawal,
  type EditorWithdrawalRefusal,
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
    payoutMethod: summary.payoutMethod ?? "PAYPAL",
    paypalEmailMasked: summary.paypalEmailMasked,
    // ⚠️ THE TAX GATE, as PRESENCE ONLY. `usPerson` is a yes/no
    // self-declaration (not PII); `hasTaxForm` says a signed certificate is on
    // file. NO key, NO download, NO byte of the document — see
    // /api/editor/tax-form.
    usPerson: summary.usPerson,
    hasTaxForm: summary.hasTaxForm,
    taxFormLabel: summary.taxFormLabel,
    taxFormFiledAt: summary.taxFormFiledAt?.toISOString() ?? null,
    // ⚠️ THE DISCORD GATE, WHOLE. `allowed` alone would make the screen say
    // "join the Discord" to an editor who HAS joined but whose membership we
    // could not check — `reason` + `userActionable` are what let the card say
    // "this is on us" instead. No token, no guild id, no ids of any kind: the
    // payload is a decision, a sentence, and a public invite link.
    discord: {
      allowed: summary.discord.allowed,
      reason: summary.discord.reason,
      message: summary.discord.message,
      joinUrl: summary.discord.joinUrl,
      actionLabel: summary.discord.actionLabel,
      userActionable: summary.discord.userActionable,
    },
    openRequest: summary.openRequest
      ? {
          id: summary.openRequest.id,
          amountCents: summary.openRequest.amountCents,
          amountCredits: summary.openRequest.amountCredits,
          status: summary.openRequest.status,
          // ⚠️ THE LABEL IS DERIVED SERVER-SIDE, ONCE. Owner 2026-08-14 wants
          // to read "Pending"/"Paid"; the STORED values stay REQUESTED/SETTLED
          // (a CHECK constraint bounds them). Serialising the label rather than
          // letting each screen map it is what stops the editor's card and the
          // admin queue showing different words for the same row — and it keeps
          // lib/editor/withdrawal.ts (which imports prisma) out of the browser
          // bundle.
          statusLabel: editorWithdrawalStatusLabel(summary.openRequest.status),
          payoutMethod: summary.openRequest.payoutMethod ?? "PAYPAL",
          paypalEmailMasked: summary.openRequest.paypalEmailMasked,
          requestedAt: summary.openRequest.requestedAt.toISOString(),
        }
      : null,
    // ⚠️ EVERY request this editor has raised, newest first — the history an
    // editor could previously never see (only `openRequest` was exposed). Same
    // server-derived `statusLabel` as `openRequest`, for the same reason: this
    // card and the admin queue must never call one row two different words.
    // `cancelReason` rides along and is simply `null` on a REQUESTED/SETTLED
    // row — there is nothing to mask, unlike the PayPal address.
    history: summary.history.map((row) => ({
      id: row.id,
      amountCents: row.amountCents,
      amountCredits: row.amountCredits,
      status: row.status,
      statusLabel: editorWithdrawalStatusLabel(row.status),
      requestedAt: row.requestedAt.toISOString(),
      settledAt: row.settledAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
    })),
  };
}

/**
 * ⛳ THE VERBS SPLIT HERE, AND THAT IS THE WHOLE POINT (2026-09-06).
 *
 * GET passes `allowIncompleteOnboarding` because `EditorOnboardingView` fetches
 * it to draw the earnings card on /editor/onboarding; without it that card 403s
 * for every editor still in onboarding, which is all of them on that page.
 *
 * POST does NOT, and must never. It is the route that takes money OUT. An
 * editor who has not finished onboarding has no filed tax certificate and no
 * confirmed payout destination, so the full gate is exactly right there. Read
 * your balance while onboarding; withdraw it after.
 */
async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const summary = await getEditorWithdrawalSummary(userId);
  return NextResponse.json(summaryBody(summary));
}

async function postHandler(req: Request) {
  // ⛔ NO `allowIncompleteOnboarding` — see the note above getHandler. This is
  // the money-out door and it keeps the full onboarding gate.
  const { userId, error } = await requireEditor();
  if (error) return error;

  // ⛔ NOT WHILE LOGGED IN AS SOMEBODY ELSE (admin "Log in as").
  //
  // The LESSER write on this same rail is already walled: `PUT
  // /api/editor/payout-account` calls this guard (that file, ~:80). Raising a
  // withdrawal is strictly larger — it mints an `EditorWithdrawalRequest` in
  // the editor's name and e-mails + Discord-pings the owner a genuine-looking
  // "<Editor> asked to withdraw $X — pay by hand", with the editor's real
  // PayPal address, for a request the editor never made. Walling the address
  // change and not the ask is an inconsistency, not an exemption.
  //
  // The recovery costs a support admin nothing they should have: the editor
  // presses their own button. Same reasoning as the batch-plan confirm door
  // (app/api/posts/batch-plan/route.ts) — the button IS the person's assent.
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const limit = await checkRateLimit(`editor-withdrawal:${userId}`, {
    ...WITHDRAWAL_RATE_LIMIT,
  });
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error:
          "Too many withdrawal requests. Try again in a little while. Your " +
          "balance is not affected.",
        retryAfterSec: limit.retryAfterSec,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }
  // ONE field is read, and only one. A body that is absent, empty, or not JSON
  // is not an error: it means "the whole balance", which is what this endpoint
  // did before the amount existed and what every older client still sends.
  let amountCredits: string | null = null;
  try {
    const body: unknown = await req.json();
    if (body && typeof body === "object") {
      const raw = (body as { amountCredits?: unknown }).amountCredits;
      // Only a STRING is accepted. A number is REFUSED rather than coerced:
      // `JSON.parse('{"amountCredits":10.005}')` has already produced a float
      // by the time it reaches here, so `String(raw)` would be laundering it.
      // `parseWithdrawalAmountCredits` gives the editor the real reason.
      if (raw !== undefined && raw !== null) amountCredits = typeof raw === "string" ? raw : "";
    }
  } catch {
    // No body / malformed JSON -> the whole balance. See above.
  }

  const result = await requestEditorWithdrawal(userId, { amountCredits });
  if (!result.ok) {
    // 409 for "you already asked" (a state CONFLICT the editor cannot fix by
    // editing the request); 400 for everything else, all of which is either
    // something the editor can fix (destination, tax form, Discord, a bad
    // amount) or something they must wait out.
    const CONFLICT: readonly EditorWithdrawalRefusal[] = ["ALREADY_OPEN"];
    const status = CONFLICT.includes(result.refusal) ? 409 : 400;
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
    payoutMethod: result.request.payoutMethod ?? "PAYPAL",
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
        statusLabel: editorWithdrawalStatusLabel(result.request.status),
        payoutMethod: result.request.payoutMethod ?? "PAYPAL",
        paypalEmailMasked: result.request.paypalEmailMasked,
        requestedAt: result.request.requestedAt.toISOString(),
      },
      ownerNotified: notified.notified,
      // Reported for the same reason `ownerNotified` is: "the owner never saw
      // it" must be visible rather than silent. The editor's request is
      // committed either way — this is diagnostics, not a status they act on.
      ownerPingedOnDiscord: notified.discordPinged,
      // The NON-PII nudge in the editor's own channel (owner 2026-08-27:
      // *"ping me in their discord chanel"*). Diagnostics, like the two above —
      // the request is committed whether or not any of the three landed.
      editorChannelPinged: notified.editorChannelPinged,
      ...summaryBody(summary),
    },
    { status: 201 },
  );
}

export const GET = routeHandler("editor/withdrawals GET", getHandler);
export const POST = routeHandler("editor/withdrawals POST", postHandler);
