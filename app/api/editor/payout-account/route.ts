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
 *
 * ═══ ⛔ ADMIN ACT-AS MAY NOT CHANGE PAYOUT ROUTING ═════════════════════════
 * `requireEditor()` resolves the ACT-AS TARGET (lib/editor/auth.ts calls
 * `resolveEffectiveSession`), and admin act-as is full act-as INCLUDING
 * mutations — the middleware non-GET wall only covers the community
 * `rc_impersonate` cookie, not this one. So an admin acting as an editor would
 * otherwise be able to rewrite that editor's PayPal destination, in the
 * editor's name, with no destination-change audit row anywhere. PUT therefore
 * calls the SAME `guardAdminImpersonation()` every creator-side payout
 * destination door already calls (creator/brand-payout-info,
 * creator/payout-rail, creator/payout-account/onboarding,
 * creator/referrals/withdraw) — one predicate, not a second lookalike check.
 *
 * GET is deliberately NOT guarded: it answers with `paypalEmailMasked` only and
 * never selects the ciphertext, so it discloses no destination to read. The
 * creator-side GETs are guarded because THEY return decrypted destinations.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  getEditorPayoutAccountView,
  setEditorPayPalEmail,
  setEditorPayoutDestination,
  setEditorTaxResidency,
} from "@/lib/editor/payout-account";

/**
 * ⛔ BOTH HANDLERS PASS `allowIncompleteOnboarding` (2026-09-06).
 *
 * Naming a payout destination IS an onboarding step — `EditorPayoutDestinationCard`
 * is mounted on /editor/onboarding — so gating it on completed onboarding made
 * the Save button 403 with "Finish your editor onboarding first" for the editor
 * who was trying to finish exactly that. Measured on a live approved editor.
 *
 * This does NOT open the money door: `POST /api/editor/withdrawals`, the only
 * route that moves money out, deliberately keeps the full gate. Setting where
 * money would go is onboarding; asking for it is not.
 *
 * The act-as wall is unaffected — `guardAdminImpersonation()` still sits in
 * front of both writes in `putHandler` below.
 */
async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const view = await getEditorPayoutAccountView(userId);
  return NextResponse.json({
    configured: view.configured,
    payoutMethod: view.payoutMethod ?? "PAYPAL",
    paypalEmailMasked: view.paypalEmailMasked,
    version: view.version,
    updatedAt: view.updatedAt?.toISOString() ?? null,
    // THE ONE TAX QUESTION (owner 2026-08-09). A yes/no self-declaration, not
    // PII — `null` means it has not been asked yet, which is a real third
    // state. Which blank form to serve, and the certificate itself, live at
    // /api/editor/tax-form.
    usPerson: view.usPerson,
  });
}

async function putHandler(req: Request) {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  // ⛔ Act-as must not change payout routing. Guards BOTH writes below (the
  // PayPal destination and the residency answer that rides with it), because
  // it sits before either of them rather than beside one.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const body = (await req.json().catch(() => null)) as
    | { paypalEmail?: unknown; payoutEmail?: unknown; payoutMethod?: unknown; usPerson?: unknown }
    | null;

  // ⚠️ `userId` is READ FROM THE SESSION, never from `body`. The body is
  // destructured to exactly one field on purpose.
  const result = body && "payoutMethod" in body
    ? await setEditorPayoutDestination(userId, body.payoutMethod, body.payoutEmail)
    : await setEditorPayPalEmail(userId, body?.paypalEmail);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, rejection: result.rejection },
      { status: 400 },
    );
  }

  // ⚠️ THE TAX QUESTION MAY RIDE ALONG, AND IS OPTIONAL. The owner asks it "at
  // payout-account setup", so the natural surface is this same card and this
  // same submit. It is optional rather than required because the residency
  // answer lives ON this row and therefore cannot be stored before it exists —
  // a caller that omits it simply answers later through
  // PUT /api/editor/tax-form, and the existing single-field callers are
  // unaffected.
  //
  // A refusal here does NOT undo the address that was just saved: the two are
  // separate facts and losing a valid address because the second field was
  // malformed would be the worse outcome. The rejection is REPORTED instead.
  let residencyError: string | null = null;
  if (body !== null && "usPerson" in body && body.usPerson !== undefined) {
    const residency = await setEditorTaxResidency(userId, body.usPerson);
    if (!residency.ok) residencyError = residency.error;
  }

  const view = await getEditorPayoutAccountView(userId);
  return NextResponse.json({
    configured: true,
    created: result.created,
    payoutMethod: result.view.payoutMethod ?? "PAYPAL",
    paypalEmailMasked: result.view.paypalEmailMasked,
    version: result.view.version,
    updatedAt: result.view.updatedAt?.toISOString() ?? null,
    usPerson: view.usPerson,
    residencyError,
  });
}

export const GET = routeHandler("editor/payout-account GET", getHandler);
export const PUT = routeHandler("editor/payout-account PUT", putHandler);
