/**
 * /api/editor/payout-account — THE EDITOR'S OWN PAYPAL DESTINATION.
 *
 * Owner, 2026-08-09, verbatim: *"have them input their paypal email though"*.
 *
 *   GET — is one on file, and (MASKED) which one.
 *   PUT — set or replace it.
 *
 * ═══ ⛔ SCOPED TO THE SESSION USER. ALWAYS. NO EXCEPTIONS. ═════════════════
 * `requireEditor()` resolves the acting editor from the SESSION, and that id is
 * the ONLY one either verb touches. A `userId` in the request body is ignored
 * entirely — it is not read, not parsed, and not passed on. Accepting one would
 * mean any editor could redirect any other editor's pay to their own PayPal,
 * which is the single worst thing this endpoint could do. The route test drives
 * a body carrying a foreign `userId` and proves the acting editor's own row is
 * the one written.
 *
 * ═══ ⛔ THE ADDRESS IS NEVER RETURNED WHOLE ════════════════════════════════
 * Both verbs answer with `paypalEmailMasked` (`ed****@example.com`) and never
 * the plaintext or the ciphertext — see
 * `EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS` in lib/editor/payout-destination.ts,
 * which the response sentinel iterates. The ciphertext is not even SELECTED by
 * `getEditorPayoutAccountView`, so there is no variable for a future `...spread`
 * to pick up.
 *
 * ⛔ NO MONEY MOVES HERE. This route imports no payout rail; `sendEditorPayout`
 * gains no caller. Storing a destination is not authorising a payment.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  getEditorPayoutAccountView,
  setEditorPayPalEmail,
} from "@/lib/editor/payout-account";

async function getHandler() {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const view = await getEditorPayoutAccountView(userId);
  return NextResponse.json({
    configured: view.configured,
    paypalEmailMasked: view.paypalEmailMasked,
    version: view.version,
    updatedAt: view.updatedAt?.toISOString() ?? null,
  });
}

async function putHandler(req: Request) {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const body = (await req.json().catch(() => null)) as
    | { paypalEmail?: unknown }
    | null;

  // ⚠️ `userId` is READ FROM THE SESSION, never from `body`. The body is
  // destructured to exactly one field on purpose.
  const result = await setEditorPayPalEmail(userId, body?.paypalEmail);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, rejection: result.rejection },
      { status: 400 },
    );
  }

  return NextResponse.json({
    configured: true,
    created: result.created,
    paypalEmailMasked: result.view.paypalEmailMasked,
    version: result.view.version,
    updatedAt: result.view.updatedAt?.toISOString() ?? null,
  });
}

export const GET = withJsonErrorBoundary("editor/payout-account GET", getHandler);
export const PUT = withJsonErrorBoundary("editor/payout-account PUT", putHandler);
