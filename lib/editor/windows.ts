/**
 * lib/editor/windows.ts — THE MARKETPLACE CLOCKS, AND THE COPY DERIVED FROM THEM.
 *
 * ═══ WHY THIS IS ITS OWN LEAF MODULE ═══════════════════════════════════════
 * The two windows used to live in `lib/editor/requests.ts`, which imports the
 * Prisma CLIENT, the credit ledger and the notification service. Three places
 * now need to STATE these durations to a human:
 *
 *   · `lib/posts/edit-gates.ts`                       — pure, worker + browser;
 *   · `components/posts/composer/ComposerAssetsStep`  — a client component;
 *   · `lib/editor/requests.ts` itself                 — the enforcement.
 *
 * The first two cannot import the third. Before this module they therefore
 * RESTATED the number as prose ("up to 24 hours"), and that prose had already
 * drifted away from the enforcement it described — see the ⚠️ below. A leaf
 * with no imports at all is what lets the sentence and the timeout be the same
 * fact. `lib/editor/requests.ts` RE-EXPORTS both constants, so every existing
 * importer is untouched (same pattern as its `lib/editor/capacity.ts` re-export).
 *
 * ═══ ⚠️ THE OWNER SAYS 24 HOURS. THE CODE ENFORCES 72. ═════════════════════
 * Owner, 2026-08-08, verbatim: *"also mention that the editor will get the
 * video to you within 24 hours after an editor has taken your job request"*.
 *
 * `EDIT_REQUEST_DELIVERY_WINDOW_MS` — the deadline actually written onto
 * `EditRequest.deliveryDeadlineAt` at claim time, and the one the Q14 sweep
 * refunds against — is **72 hours**, and it was never owner-confirmed (see its
 * declaration). So the promise the owner asked for and the promise the system
 * keeps are NOT the same number today.
 *
 * This module resolves that the only honest way: every creator-facing sentence
 * is DERIVED from the constant, so the copy cannot promise something the sweep
 * will not honour. Changing the promise to 24 hours is therefore a ONE-LINE
 * edit here — and it is a real product decision (it triples the pressure on
 * every editor and changes when jobs are auto-refunded), so it is the owner's
 * to make, not this lane's.
 */

/**
 * ═══ THE Q14 TIMERS ════════════════════════════════════════════════════════
 * ⚠️⚠️ BOTH VALUES ARE PROPOSED DEFAULTS AND ARE **NOT OWNER-CONFIRMED**.
 * Q14 says "auto-refund on timeout, both cases" and specifies NO windows; 24h /
 * 72h are this unit's proposal and are flagged in the unit report as needing an
 * owner decision. They are module constants (not env vars, not literals sprayed
 * across call sites) precisely so confirming them is a one-line change.
 */
/** How long a submitted request stays in the pool before it is refunded. */
export const EDIT_REQUEST_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How long an editor has to deliver, measured FROM THE CLAIM. */
export const EDIT_REQUEST_DELIVERY_WINDOW_MS = 72 * 60 * 60 * 1000;

const MS_PER_HOUR = 60 * 60 * 1000;

/** Whole hours in a window. Rounded, so a non-integral window still reads. */
export function windowHours(ms: number): number {
  return Math.round(ms / MS_PER_HOUR);
}

export const EDIT_REQUEST_CLAIM_WINDOW_HOURS = windowHours(
  EDIT_REQUEST_CLAIM_WINDOW_MS,
);
export const EDIT_REQUEST_DELIVERY_WINDOW_HOURS = windowHours(
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
);

/** `1 hour` / `72 hours` — a hard-coded plural reads as a bug in a promise. */
export function hoursPhrase(hours: number): string {
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

/**
 * THE DELIVERY PROMISE, in the owner's own frame.
 *
 * *"the editor will get the video to you within 24 hours AFTER AN EDITOR HAS
 * TAKEN YOUR JOB REQUEST"* — the second half is the load-bearing half. The
 * clock starts at the CLAIM, not at submit, and a sentence that said "within N
 * hours" full stop would be a promise broken by every job that sits in the pool
 * for a while. The pool wait has its own bound
 * ({@link EDIT_REQUEST_CLAIM_WINDOW_HOURS}) and its own outcome (cancel +
 * refund), which is a different fact and gets its own sentence.
 */
export const EDITOR_DELIVERY_PROMISE = `Once an editor takes your job, the finished video comes back within ${hoursPhrase(
  EDIT_REQUEST_DELIVERY_WINDOW_HOURS,
)}.`;

/**
 * What happens while nobody has taken it yet. Stated alongside the promise so
 * "within N hours" is never read as "N hours from now".
 */
export const EDITOR_CLAIM_WINDOW_NOTE = `If no editor takes it within ${hoursPhrase(
  EDIT_REQUEST_CLAIM_WINDOW_HOURS,
)}, it is cancelled and your credits come back.`;

/**
 * The WORST CASE from the moment of submission — the pool wait plus the
 * delivery window. This is the number the scheduling step needs, because the
 * creator is picking a time measured from now, not from a claim that has not
 * happened yet.
 */
export const EDIT_TURNAROUND_WORST_CASE_HOURS =
  EDIT_REQUEST_CLAIM_WINDOW_HOURS + EDIT_REQUEST_DELIVERY_WINDOW_HOURS;
