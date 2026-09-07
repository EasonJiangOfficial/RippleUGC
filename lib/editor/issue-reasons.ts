/**
 * lib/editor/issue-reasons.ts — THE BOUNDED REASON SETS FOR EVERY WAY A HUMAN
 * STEPS AWAY FROM (OR OBJECTS TO) AN EDIT REQUEST.
 *
 * ═══ WHY A LEAF WITH NO IMPORTS ════════════════════════════════════════════
 * The release dialog, the cancel dialog and the escalate dialog are CLIENT
 * components. `lib/editor/requests.ts` pulls in the Prisma client, so they
 * cannot import the reason list from there — the same constraint that forced
 * `lib/editor/windows.ts` and `lib/editor/editing-surface.ts` out into leaves.
 * A list restated as JSX literals is a list that drifts from the server's
 * validator, and this repo has already been bitten by a client control being
 * more permissive than its server.
 *
 * ═══ WHY BOUNDED CODES AND NOT FREE TEXT ═══════════════════════════════════
 * The whole point of capturing a reason is that an ADMIN ALERT can be raised on
 * it ("this editor keeps handing jobs back"). You cannot aggregate prose. So
 * every path takes a REQUIRED code from a small set plus an OPTIONAL note; the
 * one code that makes the note required is `OTHER`, because "other" with no
 * explanation carries no information at all.
 */

/** Which of the three exits/objections a row records. CHECK-constrained in the DB. */
export const EDIT_REQUEST_ISSUE_KIND = {
  /** An editor handed a CLAIMED job back to the pool. */
  EDITOR_RELEASE: "EDITOR_RELEASE",
  /** A creator withdrew their own still-unclaimed request. */
  CREATOR_CANCEL: "CREATOR_CANCEL",
  /**
   * An editor flagged a revision request as unreasonable, for the owner to
   * arbitrate. Owner, 2026-08-15: revisions stay unlimited and free, and the
   * editor's protection is an ESCALATION path rather than a cap or a paywall.
   */
  EDITOR_ESCALATION: "EDITOR_ESCALATION",
} as const;

export type EditRequestIssueKind =
  (typeof EDIT_REQUEST_ISSUE_KIND)[keyof typeof EDIT_REQUEST_ISSUE_KIND];

/** A code plus the sentence a human actually reads next to the radio button. */
export interface IssueReasonOption {
  readonly code: string;
  readonly label: string;
}

/**
 * ═══ EDITOR RELEASE ════════════════════════════════════════════════════════
 * Chosen from what actually happens to an editor who claims a job they cannot
 * finish, NOT from a generic taxonomy. Each one is separately actionable:
 * TOO_BUSY says the cap is wrong for them, SKILL_MISMATCH says the pool is
 * routing badly, BRIEF_UNCLEAR and SOURCE_UNUSABLE are both CREATOR-side
 * problems the owner would want to see, and PERSONAL is nobody's fault.
 * Collapsing them into "other" is what makes the resulting alert unactionable.
 */
export const EDITOR_RELEASE_REASONS: readonly IssueReasonOption[] = [
  { code: "TOO_BUSY", label: "I took on too much — I can't get to this in time" },
  { code: "SKILL_MISMATCH", label: "This is outside my skill set" },
  { code: "BRIEF_UNCLEAR", label: "The brief is unclear and I can't start" },
  { code: "SOURCE_UNUSABLE", label: "The source material is unusable" },
  { code: "PERSONAL", label: "Personal reasons" },
  { code: "OTHER", label: "Something else" },
];

/**
 * ═══ CREATOR CANCEL ════════════════════════════════════════════════════════
 * OPTIONAL, deliberately: a creator withdrawing their OWN still-unclaimed
 * request owes nobody an explanation, and a required field on a cancel button
 * is a dark pattern. It is captured at all because "nobody claimed it fast
 * enough" and "I uploaded the wrong footage" are different platform problems.
 */
export const CREATOR_CANCEL_REASONS: readonly IssueReasonOption[] = [
  { code: "CHANGED_MIND", label: "Changed my mind" },
  { code: "WRONG_FOOTAGE", label: "I attached the wrong footage" },
  { code: "NO_LONGER_NEEDED", label: "I don't need this video any more" },
  { code: "TOO_SLOW", label: "It was taking too long to get picked up" },
  { code: "OTHER", label: "Something else" },
];

/**
 * ═══ EDITOR ESCALATION ═════════════════════════════════════════════════════
 * Owner, 2026-08-15, verbatim on revisions: *"payment to editor happens upon
 * job request so if the creator doesnt approve, no revision, nothing just leave
 * it open, editor got paid anyway"* — and revisions stay unlimited and free.
 * The editor's protection is therefore NOT a cap: it is being able to put an
 * unreasonable request in front of the owner.
 */
export const EDITOR_ESCALATION_REASONS: readonly IssueReasonOption[] = [
  { code: "TOO_MANY_ROUNDS", label: "Too many revision rounds on one job" },
  { code: "SCOPE_CREEP", label: "They're asking for a different video, not a change" },
  { code: "CONTRADICTS_BRIEF", label: "The changes contradict the original brief" },
  { code: "ABUSIVE", label: "The messages are abusive" },
  { code: "OTHER", label: "Something else" },
];

/** The one code that makes `reasonNote` mandatory, in every set. */
export const ISSUE_REASON_OTHER = "OTHER";

/** Sanity bound on the free-text note. Matches EDIT_REVISION_NOTE_MAX's spirit. */
export const EDIT_REQUEST_ISSUE_NOTE_MAX = 1000;

/** The reason set for a kind — one lookup so no caller re-lists them. */
export const ISSUE_REASONS_BY_KIND: Record<
  EditRequestIssueKind,
  readonly IssueReasonOption[]
> = {
  EDITOR_RELEASE: EDITOR_RELEASE_REASONS,
  CREATOR_CANCEL: CREATOR_CANCEL_REASONS,
  EDITOR_ESCALATION: EDITOR_ESCALATION_REASONS,
};

/** Human label for a stored code, falling back to the code itself. */
export function issueReasonLabel(
  kind: EditRequestIssueKind,
  code: string,
): string {
  return ISSUE_REASONS_BY_KIND[kind].find((r) => r.code === code)?.label ?? code;
}

export interface IssueReasonValidation {
  readonly ok: boolean;
  /** Set when `ok` is false — safe to show the user verbatim. */
  readonly message?: string;
  /** The trimmed note, or null. Only meaningful when `ok`. */
  readonly note: string | null;
}

/**
 * THE ONE VALIDATOR. Both the release route and the cancel route call it, so a
 * new reason code can never be accepted by one and rejected by the other.
 *
 * `required` is the only difference between the editor path (a release with no
 * reason is exactly the ghosting this feature exists to replace) and the
 * creator path (see CREATOR_CANCEL_REASONS).
 */
export function validateIssueReason(
  kind: EditRequestIssueKind,
  reasonCode: string | null | undefined,
  reasonNote: string | null | undefined,
  opts: { required: boolean },
): IssueReasonValidation {
  const code = (reasonCode ?? "").trim();
  const note = (reasonNote ?? "").trim();

  if (!code) {
    if (opts.required) {
      return { ok: false, message: "Pick a reason before continuing.", note: null };
    }
    // Optional and omitted: a note with no code is discarded rather than stored
    // orphaned — the code is what makes a note aggregatable.
    return { ok: true, note: null };
  }

  if (!ISSUE_REASONS_BY_KIND[kind].some((r) => r.code === code)) {
    return { ok: false, message: "That isn't a reason we recognise.", note: null };
  }

  if (note.length > EDIT_REQUEST_ISSUE_NOTE_MAX) {
    return {
      ok: false,
      message: `Keep your note under ${EDIT_REQUEST_ISSUE_NOTE_MAX} characters.`,
      note: null,
    };
  }

  if (code === ISSUE_REASON_OTHER && !note) {
    return {
      ok: false,
      message: "Tell us what happened — “Something else” needs a sentence.",
      note: null,
    };
  }

  return { ok: true, note: note || null };
}

/**
 * ─── THE RELEASE REFUSAL CODES ────────────────────────────────────────────
 *
 * ⚠️ THEY LIVE HERE FOR THE SAME REASON THE REASON LISTS DO: the release
 * dialog is a CLIENT component and cannot import `lib/editor/requests.ts`
 * (Prisma). Restating the codes as string literals over there is exactly how
 * the board silently stopped matching its server — the client kept comparing
 * against the pre-rename `ALREADY_EARNED` for a whole release cycle, which
 * disabled the ONLY entry into escalate mode with no error anywhere.
 *
 * `lib/editor/requests.ts` re-exports this object, so every existing
 * `import { RELEASE_REFUSAL } from "@/lib/editor/requests"` still resolves.
 */
export const RELEASE_REFUSAL = {
  /** Not a marketplace editor, or switched off. */
  NOT_ELIGIBLE: "NOT_ELIGIBLE",
  /** No such request, or out of this editor's scope (deliberately the same). */
  NOT_FOUND: "NOT_FOUND",
  /** Someone else is holding it. */
  NOT_YOURS: "NOT_YOURS",
  /** It is not CLAIMED — already delivered, cancelled, or back in the pool. */
  NOT_CLAIMED: "NOT_CLAIMED",
  /**
   * ⚠️ The accrual on this job has already been PAID OUT, so it cannot be
   * forfeited and the job cannot be re-pooled. See the docblock in
   * `lib/editor/requests.ts`.
   *
   * ⚠️ THIS IS NOT THE OLD `ALREADY_EARNED`. That one refused EVERY job
   * carrying an accrual, which under pay-on-delivery meant "delivered once and
   * sent back for changes". Under pay-on-claim every claimed job carries an
   * accrual, so that refusal would have blocked ALL releases. This one fires
   * only when the money has physically left, which
   * `EDITOR_PAYOUT_ENABLED`/`EDITOR_PAYOUTS_ENABLED` make unreachable today.
   */
  ALREADY_PAID_OUT: "ALREADY_PAID_OUT",
  /** No reason given, an unknown code, or "OTHER" with no sentence. */
  BAD_REASON: "BAD_REASON",
} as const;

export type ReleaseRefusal =
  (typeof RELEASE_REFUSAL)[keyof typeof RELEASE_REFUSAL];
