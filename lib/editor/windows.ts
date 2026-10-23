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
 * ═══ ✅ RESOLVED 2026-08-15: THE DELIVERY DEADLINE IS 24 HOURS ═════════════
 * This module used to carry a standing ⚠️ that the owner had said 24 hours and
 * the code enforced 72. THAT DIVERGENCE WAS ITSELF THE DEFECT, and it lasted a
 * week: the creator-facing promise, the editor application form's help text and
 * the composer all read 72h from this constant while the owner had asked for 24
 * on 2026-08-08 — so every creator was being told a number the owner had already
 * rejected, and the sweep was refunding against it.
 *
 * Owner, 2026-08-15, closing it: *"editors should only take 24 hours to get a
 * vid back to you, somewhere in the code I think it says more but reduce to 24
 * hours"*.
 *
 * It is now one number in one place. There was never a SECOND hard-coded
 * deadline to collapse — an earlier lane had already pulled both windows out of
 * `lib/editor/requests.ts` into this leaf and made every surface DERIVE from
 * them. The divergence was between the constant and the owner, not between two
 * constants, and the fix is the one-line edit that docblock predicted.
 */

/**
 * ═══ THE Q14 TIMERS ════════════════════════════════════════════════════════
 * The CLAIM window is still this unit's proposed default (Q14 says "auto-refund
 * on timeout, both cases" and specifies no windows). The DELIVERY window is
 * OWNER-SET — see above — and must not be re-tuned without him.
 */
/** How long a submitted request stays in the pool before it is refunded. */
export const EDIT_REQUEST_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * ⚠️ OWNER-SET, 2026-08-15. How long an editor has to deliver, FROM THE CLAIM.
 *
 * THE SINGLE SOURCE FOR THE DEADLINE. It is what `claimEditRequest` and
 * `requestEditRevision` write onto `EditRequest.deliveryDeadlineAt`, what the
 * sweep measures lateness against, and what every creator- and editor-facing
 * sentence about turnaround is derived from. Nothing restates the number.
 */
export const EDIT_REQUEST_DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * ═══ HOW LONG A LATE JOB WAITS FOR THE CREATOR TO CHOOSE ═══════════════════
 * Owner, 2026-08-15: past the deadline the CREATOR chooses — refund and cancel,
 * or re-pool for another editor. That choice cannot be open-ended: a creator who
 * never opens the page would leave the job CLAIMED forever, paying nobody
 * (the editor's accrual is live but the work is not coming) and blocking the
 * request behind a decision nobody is going to make.
 *
 * So the choice has a deadline of its own, and when it expires the platform
 * takes the SAFE default: cancel and refund the creator, forfeiting the late
 * editor (`LATE_AUTO_REFUND`). Refund is the safe half because it is the only
 * outcome that cannot leave the creator paying for nothing — a silent re-pool
 * would keep their credits spent on a job they may no longer want.
 *
 * ⚠️ DELIBERATELY THE SAME NUMBER AS THE DELIVERY WINDOW, not a fifth tunable.
 * "You get as long to decide as the editor got to deliver" is a rule a human can
 * hold in their head, and one constant cannot drift from another.
 */
export const EDIT_REQUEST_LATE_DECISION_GRACE_MS = EDIT_REQUEST_DELIVERY_WINDOW_MS;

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

/** `1 hour` / `24 hours` — a hard-coded plural reads as a bug in a promise. */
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
 *
 * ⚠️ NO CREDIT CLAUSE (2026-10-23). Editing is included in Pro and Max, so most
 * requests move no credits at all and "your credits come back" would be false
 * for them. The refund sentence lives only where money actually moved
 * (`creditsCharged > 0`).
 */
export const EDITOR_CLAIM_WINDOW_NOTE = `If no editor takes it within ${hoursPhrase(
  EDIT_REQUEST_CLAIM_WINDOW_HOURS,
)}, it is cancelled.`;

/**
 * The WORST CASE from the moment of submission — the pool wait plus the
 * delivery window. This is the number the scheduling step needs, because the
 * creator is picking a time measured from now, not from a claim that has not
 * happened yet.
 */
export const EDIT_TURNAROUND_WORST_CASE_HOURS =
  EDIT_REQUEST_CLAIM_WINDOW_HOURS + EDIT_REQUEST_DELIVERY_WINDOW_HOURS;
