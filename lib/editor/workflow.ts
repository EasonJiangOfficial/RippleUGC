import { isOutAtEditor, type EditorHoldRow } from "@/lib/posts/editor-hold";
/**
 * Editor row workflow — the pure state machine behind the editor's Start /
 * Finish controls, kept side-effect-free so it is exhaustively unit-testable.
 *
 * The editor drives the job state independently of the creator's board
 * column. Active named-job clocks preserve the handoff after a board move:
 *
 *   NOT_STARTED  --START-->  IN_PROGRESS  --FINISH-->  DONE
 *
 * FINISH is special: besides stamping `editDoneAt` it flips the creator's
 * creative phase EDITING -> FEEDBACK — the SAME single transition the editor's
 * "Send to Feedback" control always performed. There is exactly one place that
 * writes `creativePhase: "FEEDBACK"` for an editor: the plan returned here.
 *
 * MONEY-FREE: this module only ever reasons about workflow state + timestamps.
 */

import { computeSessionNetMs } from "@/lib/editor/breaks";

export const EDITOR_STATES = ["NOT_STARTED", "IN_PROGRESS", "DONE"] as const;
export type EditorState = (typeof EDITOR_STATES)[number];

export type EditorAction = "START" | "FINISH";

/** The mutable current state a transition is planned against. */
export interface EditorRowState extends EditorHoldRow {
  editorState: string;
  creativePhase: string;
  /** When editing started this round — the base for the session net at FINISH. */
  editStartedAt?: Date | null;
  /** ACCUMULATED net editing ms from prior rounds (survives revision resets). */
  editNetMs?: number;
  /** ACCUMULATED closed-break count from prior rounds. */
  editBreakCount?: number;
}

/** Context for the stamps a transition writes. */
export interface EditorTransitionCtx {
  now: Date;
  editorUserId: string;
  /**
   * Σ ms of CLOSED breaks taken during the CURRENT session (this round). The
   * route computes it from the EditBreak rows (incl. any open break it closes
   * on FINISH) and passes it here so the net stays pure. Defaults to 0.
   */
  sessionBreakMs?: number;
  /** Count of CLOSED breaks in the current session (added to editBreakCount). */
  sessionBreakCount?: number;
}

/** The Prisma `data` patch a successful (non-idempotent) transition writes. */
export interface EditorTransitionPatch {
  editorState?: EditorState;
  editStartedAt?: Date;
  editDoneAt?: Date;
  editedByUserId?: string;
  creativePhase?: "FEEDBACK";
  /** Cleared when a fresh edit round starts. */
  footageApprovedAt?: null;
  /**
   * ACCUMULATED net editing ms after this FINISH (prior rounds + this session's
   * net). Absolute value — safe under the route's compare-and-set.
   */
  editNetMs?: number;
  /** ACCUMULATED closed-break count after this FINISH. */
  editBreakCount?: number;
}

export type EditorTransitionPlan =
  | {
      ok: true;
      /**
       * When `true` the request is a no-op repeat of an already-applied action
       * (double-Start / double-Finish) — the route should return the current
       * row unchanged (200) WITHOUT writing `patch` (it is empty).
       */
      idempotent: boolean;
      patch: EditorTransitionPatch;
    }
  | { ok: false; status: 409; message: string };

const EDITING = "EDITING";

/**
 * Plan the editor workflow transition for `action` against `current`.
 *
 * Pure: returns either the `data` patch to persist, an idempotent no-op, or a
 * 409 rejection. Never throws, never mutates its inputs.
 *
 * Guards:
 *   START  — only NOT_STARTED (in EDITING) may start. Repeat on IN_PROGRESS is
 *            an idempotent no-op; on DONE it is rejected (already finished).
 *   FINISH — only IN_PROGRESS may finish (you cannot Finish before Start).
 *            Repeat on DONE is an idempotent no-op.
 * Both require an active named handoff, independent of its board column.
 */
export function planEditorTransition(
  current: EditorRowState,
  action: EditorAction,
  ctx: EditorTransitionCtx,
): EditorTransitionPlan {
  const { editorState, creativePhase } = current;

  if (action === "START") {
    if (editorState === "IN_PROGRESS") {
      return { ok: true, idempotent: true, patch: {} };
    }
    if (editorState === "DONE") {
      return {
        ok: false,
        status: 409,
        message: "This video is already finished editing.",
      };
    }
    // editorState === NOT_STARTED
    if (!isOutAtEditor(current)) {
      return {
        ok: false,
        status: 409,
        message: "This video is no longer with your editor.",
      };
    }
    return {
      ok: true,
      idempotent: false,
      patch: {
        editorState: "IN_PROGRESS",
        editStartedAt: ctx.now,
        editedByUserId: ctx.editorUserId,
      },
    };
  }

  // action === FINISH
  if (editorState === "DONE") {
    return { ok: true, idempotent: true, patch: {} };
  }
  if (editorState !== "IN_PROGRESS") {
    return {
      ok: false,
      status: 409,
      message: "Start editing before finishing.",
    };
  }
  if (!isOutAtEditor(current)) {
    return {
      ok: false,
      status: 409,
      message: "This video is no longer with your editor.",
    };
  }
  // Accumulate this session's NET editing time onto the durable running total.
  // A revision cycle NULLS editStartedAt/editDoneAt but LEAVES editNetMs intact,
  // so the next FINISH ADDS the new round → total edit effort accumulates across
  // re-edits (it can never be recomputed from the volatile stamps alone).
  const sessionBreakMs = ctx.sessionBreakMs ?? 0;
  const sessionNetMs = computeSessionNetMs(
    current.editStartedAt ?? null,
    ctx.now,
    sessionBreakMs,
  );
  const priorNetMs = current.editNetMs ?? 0;
  const priorBreakCount = current.editBreakCount ?? 0;

  return {
    ok: true,
    idempotent: false,
    patch: {
      editorState: "DONE",
      editDoneAt: ctx.now,
      // The single reused EDITING -> FEEDBACK creative-phase transition.
      ...(creativePhase === EDITING ? { creativePhase: "FEEDBACK" as const } : {}),
      // A new feedback round invalidates any prior creator approval.
      footageApprovedAt: null,
      editNetMs: priorNetMs + sessionNetMs,
      editBreakCount: priorBreakCount + (ctx.sessionBreakCount ?? 0),
    },
  };
}
