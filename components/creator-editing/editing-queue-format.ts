/**
 * The `/editing` state vocabulary and its copy. Pure — no React, no transport —
 * so every label the creator reads is testable without a DOM, and the SERVER
 * route derives the state with the SAME function the client renders from.
 *
 * ═══ PORTED FROM V2, MAPPED ONTO MAIN'S FIELDS ═════════════════════════════
 * V2 had a free-floating `EditRequest` row carrying its own seven-value
 * `CreatorRequestState`. Those models were deleted from main as a duplicate
 * editing system, so there is nothing here to hold a state of its own: a job
 * IS a `ScheduledPost`, and its state is DERIVED from the columns the editor
 * round trip already writes. One derivation, in one place, so this page, the
 * queue route and the planner cannot disagree about what a row is doing.
 *
 *   (no V2 equivalent)      → clips staged on a post that has not been sent:
 *                             READY_TO_SEND. New here, because on main the
 *                             clips land on a draft post before the hand-off.
 *   V2 AVAILABLE            → creativePhase EDITING + editorState NOT_STARTED
 *   V2 CLAIMED              → creativePhase EDITING + editorState IN_PROGRESS
 *   V2 DELIVERED            → editedVideoId set AND videoId !== editedVideoId
 *   V2 "the cut is on this post" → editedVideoId set AND videoId === editedVideoId
 *   V2 remake / revision    → EDITING + NOT_STARTED + editRevisionCount > 0
 *   V2 TIMED_OUT_UNCLAIMED  → NOTHING ON MAIN PRODUCES IT. Not rendered.
 *   V2 TIMED_OUT_UNDELIVERED→ NOTHING ON MAIN PRODUCES IT. Not rendered.
 *   V2 WITHDRAWN / CANCELLED→ no terminal row survives a withdrawal here; the
 *                             post returns to FILMING. See `canWithdraw`.
 *
 * ⚠️ AND THE VOCABULARY IS ASSIGNED-EDITOR, NEVER POOL. Owner, 2026-08-19:
 * *"when I tell you to move v2 stuff over adapt it to the current system not
 * the v2 credit system or pool editing"* / *"pool eiditing shouldnt be on
 * production right now"*. V2's labels were pool-shaped — "Waiting for AN
 * editor" to claim, "nobody claimed it", "Find another editor". Main has one
 * editor per creator, assigned BY THE ORG, and production carries zero pool
 * tasks. So every label here names *your* editor, and nothing offers to find a
 * different one: only the org assigns.
 *
 * ⚠️ THE TWO TIMEOUT STATES ARE DELIBERATELY ABSENT, AND THAT IS THE HONEST
 * ANSWER, NOT AN OMISSION. V2 produced them from a claim deadline, a delivery
 * deadline and a sweep that refunded credits. Main has no claim-deadline
 * column, no sweep that writes either outcome, and no credits at all by
 * standing rule. Rendering "no editor picked this up in time" would promise a
 * deadline nothing enforces and a refund nothing pays. Copy describing a
 * mechanism that does not exist is exactly the dishonest status display this
 * product must not ship, so the states are OMITTED rather than reworded into
 * something equally untrue. Add them when a sweep exists to write them.
 *
 * ⚠️ NO EM DASHES in anything returned from this file. It is all user-facing.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "How long has the editor had this." Rounded DOWN and coarse on purpose: a
 * creator wants "3 days", not "3 days 4 hours 11 minutes", and a number that
 * ticks every minute reads as a countdown when there is no deadline.
 */
export function elapsedLabel(
  since: string | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!since) return null;
  const started = Date.parse(since);
  if (Number.isNaN(started)) return null;
  const ms = now - started;
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) {
    const m = Math.floor(ms / MINUTE);
    return `${m} minute${m === 1 ? "" : "s"} ago`;
  }
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const d = Math.floor(ms / DAY);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** The row's headline. Posts have no title column, so the description is it. */
export function rowLabel(row: { description?: string | null }): string {
  const text = row.description?.trim();
  if (!text) return "Untitled post";
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE STATES
// ═══════════════════════════════════════════════════════════════════════════

export const CREATOR_EDITING_STATES = [
  "READY_TO_SEND",
  "AWAITING_EDITOR",
  "EDITOR_WORKING",
  "REVISING",
  "DELIVERED",
  "IN_USE",
] as const;

export type CreatorEditingState = (typeof CREATOR_EDITING_STATES)[number];

/** The columns the state is derived from. Exactly the editor round trip. */
export interface EditingStateRow {
  readonly creativePhase?: string | null;
  /** How many clips/images/sounds the creator has attached (PostEditAsset). */
  readonly editAssetCount?: number | null;
  readonly editorState?: string | null;
  readonly videoId?: string | null;
  readonly editedVideoId?: string | null;
  readonly editRevisionCount?: number | null;
}

/**
 * The one derivation. `null` means "this row is not part of the editor round
 * trip at all" — the caller drops it rather than inventing a sixth state.
 *
 * Order matters. A delivered cut is checked BEFORE the phase, because the
 * editor's Finish leaves the row in FEEDBACK while `videoId` is still the raw
 * footage, and that row is HELD (lib/posts/editor-hold.ts `hasUnacceptedEdit`,
 * whose exact condition the first branch restates). Filing it under "waiting"
 * would hide the only thing on this page the creator has to act on.
 */
export function resolveEditingState(
  row: EditingStateRow,
): CreatorEditingState | null {
  const edited = row.editedVideoId ?? null;
  if (edited) return row.videoId === edited ? "IN_USE" : "DELIVERED";
  if (row.creativePhase !== "EDITING") {
    // Clips are staged on the post but it has not gone anywhere. Without this
    // the material a creator dropped in would be invisible until they pressed
    // send, and a withdrawal would make a post vanish off the page entirely.
    const staged =
      row.creativePhase === "NOT_STARTED" || row.creativePhase === "FILMING";
    return staged && (row.editAssetCount ?? 0) > 0 ? "READY_TO_SEND" : null;
  }
  if (row.editorState === "IN_PROGRESS") return "EDITOR_WORKING";
  return (row.editRevisionCount ?? 0) > 0 ? "REVISING" : "AWAITING_EDITOR";
}

export interface CreatorEditingStateMeta {
  readonly label: string;
  /**
   * A token-based Tailwind text colour, never a raw hue — the same convention
   * V2's `CREATOR_REQUEST_STATE_META` used (one pigment plus ok/warn), so a
   * status reads in both themes instead of vanishing in one.
   */
  readonly tone: string;
  /** TRUE when this state is the CREATOR's move, not the editor's. */
  readonly needsYou: boolean;
}

export const CREATOR_EDITING_STATE_META: Record<
  CreatorEditingState,
  CreatorEditingStateMeta
> = {
  READY_TO_SEND: {
    label: "Ready to send",
    tone: "text-themed-muted",
    needsYou: true,
  },
  AWAITING_EDITOR: {
    label: "Sent to your editor",
    tone: "text-themed-muted",
    needsYou: false,
  },
  EDITOR_WORKING: {
    label: "Editor working",
    tone: "text-[var(--color-primary)]",
    needsYou: false,
  },
  REVISING: {
    label: "Back for changes",
    tone: "text-[var(--color-warning)]",
    needsYou: false,
  },
  DELIVERED: {
    label: "Delivered",
    tone: "text-[var(--color-success)]",
    needsYou: true,
  },
  IN_USE: {
    label: "On the post",
    tone: "text-[var(--color-success)]",
    needsYou: false,
  },
};

/** The row a state note is written about. */
export interface EditingNoteRow {
  readonly editorName?: string | null;
  readonly editAssetCount?: number | null;
  readonly editStartedAt?: string | null;
  readonly editorDeliveredAt?: string | null;
  readonly editRevisionCount?: number | null;
}

/**
 * The sentence under the state label. It names a fact that already happened,
 * never a deadline: there is no clock on main that could enforce one, and V2's
 * "due back by" wording would be a promise nothing keeps.
 */
export function stateNote(
  state: CreatorEditingState,
  row: EditingNoteRow,
  now: number = Date.now(),
): string {
  const who = row.editorName?.trim() || "Your editor";
  switch (state) {
    case "READY_TO_SEND": {
      const n = row.editAssetCount ?? 0;
      return `${n} file${n === 1 ? "" : "s"} attached. Nothing has gone to an editor yet.`;
    }
    case "AWAITING_EDITOR":
      return `${who} has this and has not started on it yet.`;
    case "EDITOR_WORKING": {
      const since = elapsedLabel(row.editStartedAt, now);
      return since
        ? `${who} started editing ${since}.`
        : `${who} is editing this now.`;
    }
    case "REVISING": {
      const round = (row.editRevisionCount ?? 0) + 1;
      return `You asked for changes, so it went back to ${who}. This is round ${round}.`;
    }
    case "DELIVERED": {
      const since = elapsedLabel(row.editorDeliveredAt, now);
      return since
        ? `${who} sent the finished cut back ${since}. This post will not publish until you pick a video.`
        : `${who} sent the finished cut back. This post will not publish until you pick a video.`;
    }
    case "IN_USE":
      return "The edited cut is the video this post publishes.";
  }
}

/**
 * V2's "Withdraw and refund", minus the refund.
 *
 * ⚠️ ONLY BEFORE THE EDITOR OPENS IT. V2 offered a withdrawal from AVAILABLE
 * only, because a claimed job is somebody's work in progress. The same rule
 * holds here for the same reason, which is why the control is absent rather
 * than present-and-409ing. A withdrawn post goes back to FILMING and LEAVES
 * this page: main keeps no request object that could carry a terminal
 * "Withdrawn" state, and minting a column to fake one would be the start of a
 * second editing model — the exact thing V2's models were deleted to prevent.
 *
 * ⚠️ IT TAKES THE STATE, NOT THE ROW. The wire row carries `state` and NOT
 * `creativePhase`, so a version of this that re-derived from the row returned
 * false for every row on the page and the control never rendered at all. It
 * type-checked, because every field of `EditingStateRow` is optional.
 */
export function canWithdraw(state: CreatorEditingState | null): boolean {
  return state === "AWAITING_EDITOR";
}

/** V2's "Find another editor" is NOT here: only the org assigns an editor. */
export const WITHDRAW_LABEL = "Pull it back";
export const WITHDRAW_DONE =
  "Pulled back from your editor. The post is in your planner, still filming.";
