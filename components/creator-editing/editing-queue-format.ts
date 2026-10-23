import { isOutAtEditor, type EditorHoldRow } from "@/lib/posts/editor-hold";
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
  "EDITOR_FINISHED",
] as const;

export type CreatorEditingState = (typeof CREATOR_EDITING_STATES)[number];

/** The columns the state is derived from. Exactly the editor round trip. */
export interface EditingStateRow extends EditorHoldRow {
  readonly creativePhase?: string | null;
  /** How many clips/images/sounds the creator has attached (PostEditAsset). */
  readonly editAssetCount?: number | null;
  readonly editorState?: string | null;
  readonly videoId?: string | null;
  readonly editedVideoId?: string | null;
  readonly editorDeliveredAt?: string | Date | null;
  readonly editRevisionCount?: number | null;
  /** `ScheduledPost.status`. Decides whether an ask is still open. */
  readonly status?: string | null;
  /**
   * ⚠️ THE ONE EDITING FACT THAT DOES NOT LIVE ON `ScheduledPost` —
   * editing-intake-09.
   *
   * TRUE when this post has an `EditRequest` still out with the editors
   * (AVAILABLE or CLAIMED). The pool rail stamps no job clock on the post
   * (its intake only moves the card to Editing, lib/editor/requests.ts), and
   * the column is a label, because the pool's job is `EditRequest` and not the
   * post's columns. Reading the row alone therefore made the board say
   * "Not sent yet — Send clips to Ripple editors · 4 credits", with a live
   * send button, over a job the creator had already paid for and a pool editor
   * had already claimed.
   *
   * Rather than teach the pool arm to stamp a job marker on the post,
   * the READ joins the request: `app/api/creator/editing-queue/route.ts`
   * selects the open requests and passes this flag in. Omitted/undefined keeps
   * every existing caller (the planner slideout, the tests) on exactly the
   * behaviour they had.
   */
  readonly hasLivePoolRequest?: boolean | null;
}

/**
 * Statuses that mean the post already ran its course. An ask can still be
 * OPEN on a SCHEDULED, PENDING_APPROVAL, PUBLISHING or REJECTED row (the
 * first three publish later, the last is re-submitted), so only these four
 * settle it.
 */
const SETTLED_STATUSES: ReadonlySet<string> = new Set([
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "CANCELLED",
  "FAILED",
]);

/**
 * Did the editor round trip actually leave a mark on this row.
 *
 * Every column read here is written ONLY by the editor: `editorState` by
 * `planEditorTransition` (lib/editor/workflow.ts), `editorDeliveredAt` by the
 * delivery route, and `editRevisionCount` by REQUEST_REVISION, which is only
 * reachable once an editor has finished a round. `creativePhase` is
 * deliberately NOT in this list. See `resolveEditingState`.
 */
function editorTouched(row: EditingStateRow): boolean {
  return (
    Boolean(row.editorDeliveredAt) ||
    ((row.editorState ?? "NOT_STARTED") !== "NOT_STARTED") ||
    (row.editRevisionCount ?? 0) > 0
  );
}

/**
 * The one derivation. `null` means "this row is not, and never was, an editing
 * job" — the caller drops it rather than inventing a sixth state.
 *
 * Order matters. A delivered cut is checked BEFORE the phase, because the
 * editor's Finish leaves the row in FEEDBACK while `videoId` is still the raw
 * footage, and that row is HELD (lib/posts/editor-hold.ts `hasUnacceptedEdit`,
 * whose exact condition the first branch restates). Filing it under "waiting"
 * would hide the only thing on this page the creator has to act on.
 *
 * ⚠️ `creativePhase === "EDITING"` IS NOT, BY ITSELF, EVIDENCE OF AN EDITOR.
 * Owner, 2026-08-20: *"there should only be editing jobs showing ... not past
 * videos that were posted that werent using any editors"*. `creativePhase` is
 * the planner's free-form grouping column: `lib/planner/creative-phase.ts` says
 * in as many words that "users freely move posts between phases via the planner
 * dropdown - there is NO transition matrix; any phase can move to any other
 * phase", and the PATCH accepts a phase-only change even on a PUBLISHED row.
 * So a creator who cuts their own video and drags the row into their Editing
 * column, or who drops spare clips into the tray that
 * `components/posts/RawClipsArea.tsx` renders on EVERY post, was filling this
 * page with videos no editor ever saw.
 *
 * The narrowing is one word: an OPEN ask. Both soft signals (the phase, and
 * staged clips) only mean something while the post can still publish, so on a
 * settled post they are ignored unless the editor really did touch the row.
 * The hard signals — a delivered cut, a delivery stamp, a non-default
 * `editorState`, a revision round — are never ignored, because a job that WAS
 * real stays real after the post goes live. That is what keeps the Done tab
 * populated instead of emptying itself the moment a post publishes.
 *
 * ⚠️ It does NOT narrow "out at the editor". `lib/editor/videos.ts` keys the
 * editor's own dashboard on the same `isOutAtEditor` job clocks, so every row
 * this still admits is a row an editor is really looking at.
 */
export function resolveEditingState(
  row: EditingStateRow,
): CreatorEditingState | null {
  const edited = row.editedVideoId ?? null;
  if (edited) return row.videoId === edited ? "IN_USE" : "DELIVERED";
  const open = !SETTLED_STATUSES.has(row.status ?? "");
  if (isOutAtEditor(row)) {
    if (!open && !editorTouched(row)) return null;
    if (row.editorState === "IN_PROGRESS") return "EDITOR_WORKING";
    return (row.editRevisionCount ?? 0) > 0 ? "REVISING" : "AWAITING_EDITOR";
  }
  // Clips are staged on the post but it has not gone anywhere. Without this
  // the material a creator dropped in would be invisible until they pressed
  // send, and a withdrawal would make a post vanish off the page entirely.
  // ⛳ A LIVE POOL REQUEST OUTRANKS "Not sent yet" — editing-intake-09.
  //
  // BEFORE the staged branch, and that ORDER is the fix: a pool send leaves
  // the row's clips in the tray, so both conditions hold
  // at once and whichever is read first decides what the creator is told. The
  // paid, claimed job is the true one. AWAITING_EDITOR is the honest name for
  // it (nobody has started; the card renders "with the editors") and it is a
  // state the IN_PROGRESS tab already knows, so no new vocabulary is minted.
  //
  // ⚠️ ALSO the branch that puts BATCH rows on the board at all. A row planned
  // by `POST /api/posts/batch-plan` is `NOT_STARTED` with its material on
  // `EditRequestAsset`, so `editAssetCount` is 0 and every branch above and
  // below dropped it — five paid jobs, 20 credits, and nothing on the page
  // that names them.
  if (open && row.hasLivePoolRequest === true) return "AWAITING_EDITOR";

  // Column-free (owner, 2026-10-13: Editing is "just a stage"): a card dragged
  // into Editing or Feedback with clips on it is still waiting to be sent.
  // Not-out-at-an-editor and no-live-pool-request are settled above. A round
  // an editor already FINISHED (or is working) is not "ready to send" — HAND_OFF
  // refuses DONE — so it falls to the editorTouched branch below. NOT_STARTED
  // with a bumped revision count (a re-staged revision) stays here.
  const unworked = (row.editorState ?? "NOT_STARTED") === "NOT_STARTED";
  if (open && unworked && (row.editAssetCount ?? 0) > 0) return "READY_TO_SEND";

  /**
   * LAST, and strictly additive: every row reaching here would otherwise be
   * dropped. An editor really worked this row (`editorTouched` — hard signals
   * only) but the creator has since moved `creativePhase` on, which is what
   * FINISH itself does (EDITING -> FEEDBACK, lib/editor/workflow.ts) and what
   * publishing does again (-> POSTED). Without this branch the Done tab was
   * empty on real data while 28 of the owner's own published posts had an
   * editor's `editorState: "DONE"`, `editedByUserId` and `editStartedAt` on
   * them — the pre-`editedVideoId` flow wrote the finished cut straight to
   * `videoId`, so nothing here is null-able back into `IN_USE`.
   *
   * ⚠️ It must stay BELOW the READY_TO_SEND branch. REQUEST_REVISION resets
   * `editorState` to NOT_STARTED but LEAVES `editRevisionCount` bumped
   * (lib/footage/workflow.ts), so a re-staged post is `editorTouched` and would
   * otherwise be filed as finished while the creator is still loading clips.
   */
  if (editorTouched(row)) {
    return row.editorState === "IN_PROGRESS"
      ? "EDITOR_WORKING"
      : "EDITOR_FINISHED";
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE TWO TABS
// ═══════════════════════════════════════════════════════════════════════════

export const EDITING_TABS = ["IN_PROGRESS", "DONE"] as const;
export type EditingTab = (typeof EDITING_TABS)[number];

export const EDITING_TAB_LABEL: Record<EditingTab, string> = {
  IN_PROGRESS: "In progress",
  DONE: "Done",
};

/**
 * Owner, 2026-08-20: *"there should be a tab for in progress jobs vs done
 * jobs"*. The boundary is the PUBLISH HOLD, not a fresh opinion about what
 * "done" feels like.
 *
 * `IN_USE` is the single state where `videoId === editedVideoId`, and that is
 * exactly the condition that releases `hasUnacceptedEdit`
 * (lib/posts/editor-hold.ts). Every other state is either still held by
 * `editorHoldReason` or has not been sent yet, so somebody still owes
 * something: the editor owes a cut, or the creator owes a choice. `DELIVERED`
 * therefore stays under In progress even though the editor has finished, which
 * is right — the post will not publish until the creator picks a video.
 *
 * Derived from the ONE state vocabulary above, so a tab can never disagree with
 * the label printed on the block inside it.
 */
export function editingTab(state: CreatorEditingState): EditingTab {
  // `EDITOR_FINISHED` joins it: the editor finished and the creator has moved
  // the post on, so the round trip is over and nobody owes anything either way.
  return state === "IN_USE" || state === "EDITOR_FINISHED"
    ? "DONE"
    : "IN_PROGRESS";
}

export interface CreatorEditingStateMeta {
  readonly label: string;
  /**
   * A token-based Tailwind text colour, never a raw hue — the same convention
   * V2's `CREATOR_REQUEST_STATE_META` used (one pigment plus ok/warn), so a
   * status reads in both themes instead of vanishing in one.
   *
   * ⚠️ NEVER --color-primary. Spec §6 (docs/design/RIPPLE-LINEAR-SPEC.md)
   * reserves the blue for the ONE action per view plus nav/focus/selected, and
   * "Editor working" used to take it — so the marker on a row the creator
   * cannot act on was the same colour as the button on the row they can.
   * A neutral state gets the neutral ladder; the semantic trio carries the
   * rest.
   */
  readonly tone: string;
  /** TRUE when this state is the CREATOR's move, not the editor's. */
  readonly needsYou: boolean;
}

export const CREATOR_EDITING_STATE_META: Record<
  CreatorEditingState,
  CreatorEditingStateMeta
> = {
  /**
   * ⚠️ THE LABEL IS NOT DRAWN ON THE CREATOR'S CARD. Owner, 2026-09-01:
   * *"not sent yet and ready to send tell the same message, not sent yet keep
   * that delete the other one"*. `EditingJobsList` suppresses the badge for
   * this one state and the metadata line carries "Not sent yet" as a pill.
   * The entry stays because the vocabulary must be total (the editor's table
   * mirrors it key for key) — it is just no longer painted.
   */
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
    // A step up the neutral ladder from the two muted states above, so
    // "someone is on it" still reads stronger than "queued" without spending
    // the accent on a row that needs nothing from the creator.
    tone: "text-themed-body",
    needsYou: false,
  },
  REVISING: {
    label: "Back for changes",
    tone: "text-[var(--color-warning)]",
    needsYou: false,
  },
  /**
   * ⚠️ IT IS NOT CALLED "Delivered" ANY MORE, AND THAT IS THE FIX FOR A REAL
   * COLLISION. Owner, 2026-09-01: *"for the deliverd appears twice instead of
   * on post figure out a tasteful solution"*. The IN_USE rename below took the
   * word "Delivered", and the "All" filter on the jobs list draws both states
   * in one column, so two different things wore one green word side by side.
   *
   * ⚠️ THE FIX IS THAT THE TWO WORDS DIFFER, NOT WHICH TWO WORDS THEY ARE.
   * This briefly read "Review the cut", naming the decision the row asks for.
   * The owner overruled it, 2026-09-01: *"in use and delivered are fine
   * statuses just use those as the labels"*. The collision is still solved —
   * "Delivered" and "In use" are different words — and the state names are
   * what he reads them as, so the badges now say them.
   *
   * The state is still `DELIVERED`: the enum, the column derivation and the
   * editor's own catalogue key were never touched by any of this.
   */
  DELIVERED: {
    label: "Delivered",
    // ⚠️ AMBER, NOT GREEN, AND THE HUE IS HALF THE FIX. Two green badges in
    // one list read as the same thing at a glance even after the words differ.
    // Green now means SETTLED on this page and nothing else (IN_USE,
    // EDITOR_FINISHED); amber means somebody still owes a move (REVISING here
    // too). Colour is never the only carrier — the word says it as well.
    tone: "text-[var(--color-warning)]",
    needsYou: true,
  },
  IN_USE: {
    // Owner, 2026-09-01, twice. First *"rename 'on the post' to 'delivered'"*,
    // which landed on the word DELIVERED already had. Then, once both states
    // were on screen together: *"in use and delivered are fine statuses just
    // use those as the labels"*. So this is the STATE NAME, and the other half
    // of the old collision went back to being the state name too.
    //
    // WORDS ONLY, throughout: `IN_USE` is still videoId === editedVideoId, the
    // condition that releases the publish hold in lib/posts/editor-hold.ts.
    label: "In use",
    tone: "text-[var(--color-success)]",
    needsYou: false,
  },
  EDITOR_FINISHED: {
    label: "Editing finished",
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
    case "READY_TO_SEND":
      /**
       * ⛳ THE ROW ALREADY SAYS BOTH HALVES. Owner, 2026-08-28: *"It's hella
       * cramped and it's hella wordy"*.
       *
       * It read `"{n} files attached. Nothing has gone to an editor yet."` and
       * `EditingJobsList` prints the file count as a chip ("3 clips · 0 refs")
       * and the state as its own line ("Not sent yet") DIRECTLY ABOVE this
       * sentence — seen rendered, both facts twice on one card.
       *
       * ⛔ NOW EMPTY. Owner, 2026-09-01: *"add anything else send it remove
       * that text"*. The row prints "Not sent yet" as a pill and the button
       * below it says "Send clips to Ripple editors", so the instruction was
       * a third telling of the same thing. Callers must not render an empty
       * paragraph — `EditingQueueView` gates on a non-empty note.
       */
      return "";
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
    case "DELIVERED":
      /**
       * ⛳ ONE CLAUSE, NOT TWO. The dropped half was `"{who} sent the finished
       * cut back {since}."` — and the row above it already carries the
       * DELIVERED badge, the counterpart and "Waiting on you 9h". What is kept
       * is the CONSEQUENCE, which nothing else on the card states and which is
       * why this row is asking the creator for a decision at all.
       *
       * `who` and `elapsedLabel` are deliberately no longer read here; both
       * are still on the row, drawn by `EditingJobsList`.
       */
      return "This post will not publish until you pick a video.";
    case "IN_USE":
      return "The edited cut is the video this post publishes.";
    case "EDITOR_FINISHED":
      // No clock and no claim about WHICH video is on the post: this row is
      // here because the editor finished, not because a cut was matched to
      // `videoId`, and saying more than that would be the dishonest status
      // display the rest of this file refuses to ship.
      return `${who} finished editing this one.`;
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
