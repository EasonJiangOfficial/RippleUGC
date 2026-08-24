/**
 * lib/editor/deadlines.ts — THE TWO EDITOR CLOCKS, AND NOTHING ELSE.
 *
 * THE PROBLEM: a post handed to an editor sits in `creativePhase: "EDITING"`
 * forever. `lib/posts/editor-hold.ts` correctly refuses to publish raw clips
 * while it is there, so an editor who never presses Start (or never delivers)
 * holds the post for good. The hold was unbounded; this module bounds it.
 *
 * ⛔ WHAT A BLOWN DEADLINE DOES: it raises an `EditorEscalation` and notifies
 * the creator. THAT IS ALL. It changes NO phase, NO status and NO video
 * pointer, and it is NOT a publish gate. `lib/posts/editor-hold.ts` stays the
 * SINGLE authority on whether a post is held at an editor, and it reads
 * `creativePhase` + `videoId` + `editedVideoId` only — none of the three
 * columns here. That file needs zero diff for this feature and got none.
 *
 * ── NULL MEANS "NO DEADLINE" ────────────────────────────────────────────────
 * Every pre-existing ScheduledPost row, and every post that never went to an
 * editor, has NULL in all three columns. The sweep MUST therefore be written
 * `WHERE col < now()` — SQL three-valued logic makes `NULL < now()` UNKNOWN,
 * so those rows are excluded for free. The tempting-looking inverse,
 * `WHERE NOT (col > now())`, ALSO evaluates to UNKNOWN for NULL and therefore
 * ALSO excludes them — which means a sweep written that way matches NOTHING AT
 * ALL and fails silently forever. `overdueDeadlineWhere` below is the one
 * place the clause is built, and `lib/editor/__tests__/deadlines.test.ts` pins
 * its shape so the broken form cannot be substituted.
 *
 * ── WHO WRITES WHICH CLOCK ──────────────────────────────────────────────────
 *   HAND_OFF         → `handOffDeadlinePatch`   (lib/footage/workflow.ts)
 *   START            → `startDeadlinePatch`     (app/api/editor/videos/[id])
 *   FINISH           → `finishDeadlinePatch`    (app/api/editor/videos/[id])
 *   REQUEST_REVISION → `revisionDeadlinePatch`  (lib/footage/workflow.ts)
 * Every one of them is a plain object spread into an existing Prisma `data`,
 * so no write path grew a second query or a second transaction.
 */

/**
 * How long the assigned editor has to press START after a hand-off.
 *
 * Matches V2's `EDIT_REQUEST_CLAIM_WINDOW_MS` (lib/editor/windows.ts on
 * feat/ripple-v2-hyper-credits), verified 2026-08-21. V2's constant governs a
 * paid marketplace pool and refunds credits on timeout; this one governs an
 * assigned editor and refunds nothing, because nothing was ever charged.
 *
 * ponytail: a code constant, so there is no per-org override — every org gets
 * 24h/24h. Upgrade path when one asks for their own: two nullable Int columns
 * (`editClaimWindowHours`, `editDeliveryWindowHours`) on the org's `User` row,
 * read here with these values as the fallback. Not built until asked for: no
 * org has asked, and a nullable column nobody sets is a migration plus a join
 * that buys nothing.
 */
export const EDIT_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

/** How long the editor has to deliver a cut, measured from START. Same 24h. */
export const EDIT_DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The `EditorEscalation.reason` values THIS module raises. The model's column
 * comment lists four; the other two (EDITOR_BLOCKED, CREATOR_REPORTED) are
 * human-raised and belong to whoever builds that surface.
 */
export type DeadlineEscalationReason = "CLAIM_TIMEOUT" | "DELIVERY_TIMEOUT";

/** The three deadline columns, as a Prisma-assignable partial. */
export interface EditDeadlinePatch {
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
  editDeadlineMissedAt?: Date | null;
}

/** The clocks a row carries, as the sweep and the predicate read them. */
export interface EditDeadlineRow {
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
}

/** HAND_OFF: the claim clock starts; nothing else is running yet. */
export function handOffDeadlinePatch(now: Date): EditDeadlinePatch {
  return {
    editClaimDueAt: new Date(now.getTime() + EDIT_CLAIM_WINDOW_MS),
    editDeliveryDueAt: null,
    editDeadlineMissedAt: null,
  };
}

/** START: the claim was answered, so the delivery clock replaces it. */
export function startDeadlinePatch(now: Date): EditDeadlinePatch {
  return {
    editClaimDueAt: null,
    editDeliveryDueAt: new Date(now.getTime() + EDIT_DELIVERY_WINDOW_MS),
    editDeadlineMissedAt: null,
  };
}

/** FINISH: the cut is back, so nothing is owed. Both clocks stop. */
export function finishDeadlinePatch(): EditDeadlinePatch {
  return { editClaimDueAt: null, editDeliveryDueAt: null };
}

/**
 * REQUEST_REVISION: a NEW round, so a NEW delivery clock. Inheriting the old
 * round's due date would make the revision born overdue and escalate on the
 * next tick. `editDeadlineMissedAt` clears for the same reason — the previous
 * round's escalation must not suppress this round's.
 */
export function revisionDeadlinePatch(now: Date): EditDeadlinePatch {
  return {
    editClaimDueAt: null,
    editDeliveryDueAt: new Date(now.getTime() + EDIT_DELIVERY_WINDOW_MS),
    editDeadlineMissedAt: null,
  };
}

/**
 * THE SWEEP'S `where`, built in exactly one place.
 *
 * `{ lt: now }` is the NULL-safe form (see the module docblock). Read it as
 * "a clock that exists AND has run out" — a NULL clock is not overdue, it is
 * absent. `editDeadlineMissedAt: null` is the idempotency half: a row already
 * escalated is never picked up again until a legitimate new round clears it.
 */
export function overdueDeadlineWhere(now: Date) {
  return {
    editDeadlineMissedAt: null,
    OR: [{ editClaimDueAt: { lt: now } }, { editDeliveryDueAt: { lt: now } }],
  };
}

/**
 * The in-memory mirror of `overdueDeadlineWhere`'s OR: which clock blew, or
 * `null` when none has. The sweep uses it to label the row the query already
 * selected; the tests use it to prove NULL clocks are never overdue.
 *
 * Claim wins a tie. In practice both are never set at once (START swaps one
 * for the other), and the claim is the earlier stage, so it is the honest
 * label if a hand-crafted row ever carries both.
 */
export function overdueReason(
  row: EditDeadlineRow,
  now: Date,
): DeadlineEscalationReason | null {
  if (row.editClaimDueAt != null && row.editClaimDueAt.getTime() < now.getTime()) {
    return "CLAIM_TIMEOUT";
  }
  if (
    row.editDeliveryDueAt != null &&
    row.editDeliveryDueAt.getTime() < now.getTime()
  ) {
    return "DELIVERY_TIMEOUT";
  }
  return null;
}

/**
 * `EditorEscalation.dedupeKey` — the second line of defence behind
 * `editDeadlineMissedAt`, per the model's column comment. The marker can be
 * legitimately cleared by a new round, so the key carries the round number and
 * a re-escalation of the SAME round still collides at the unique index.
 */
export function escalationDedupeKey(
  reason: DeadlineEscalationReason,
  postId: string,
  revisionNumber: number,
): string {
  const slug = reason === "CLAIM_TIMEOUT" ? "claim-timeout" : "delivery-timeout";
  return `${slug}:${postId}:${revisionNumber}`;
}

/** The creator-facing sentence. No em dashes (repo copy rule). */
export function deadlineNotificationBody(
  reason: DeadlineEscalationReason,
  videoLabel: string,
): string {
  const label = videoLabel.trim() || "your video";
  return reason === "CLAIM_TIMEOUT"
    ? `Your editor has not started "${label}" within 24 hours. Ripple has flagged it for help. Your clips are safe and nothing was published.`
    : `Your editor has not sent "${label}" back within 24 hours. Ripple has flagged it for help. Your clips are safe and nothing was published.`;
}

/** The escalation row's note, for whoever picks it out of the queue. */
export function escalationNote(
  reason: DeadlineEscalationReason,
  dueAt: Date,
): string {
  const what = reason === "CLAIM_TIMEOUT" ? "claim" : "delivery";
  return `Editor ${what} deadline passed at ${dueAt.toISOString()}. Raised by the timeout sweep; no phase, status or video was changed.`;
}
