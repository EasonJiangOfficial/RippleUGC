/**
 * Editor row workflow — the pure state machine behind the editor's Start /
 * Finish controls, kept side-effect-free so it is exhaustively unit-testable.
 *
 * The workflow is layered ON TOP of the creator's `creativePhase`: an editor
 * only ever acts on a row the creator has in the EDITING phase. Within that
 * phase the editor drives their own sub-state:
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

export const EDITOR_STATES = ["NOT_STARTED", "IN_PROGRESS", "DONE"] as const;
export type EditorState = (typeof EDITOR_STATES)[number];

export type EditorAction = "START" | "FINISH";

/** The mutable current state a transition is planned against. */
export interface EditorRowState {
  editorState: string;
  creativePhase: string;
}

/** Context for the stamps a transition writes. */
export interface EditorTransitionCtx {
  now: Date;
  editorUserId: string;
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
 * Both require the row still be in the EDITING creative phase.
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
    if (creativePhase !== EDITING) {
      return {
        ok: false,
        status: 409,
        message: "Only a video in the Editing phase can be started.",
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
  if (creativePhase !== EDITING) {
    return {
      ok: false,
      status: 409,
      message: "Only a video in the Editing phase can be sent to Feedback.",
    };
  }
  return {
    ok: true,
    idempotent: false,
    patch: {
      editorState: "DONE",
      editDoneAt: ctx.now,
      // The single reused EDITING -> FEEDBACK creative-phase transition.
      creativePhase: "FEEDBACK",
      // A new feedback round invalidates any prior creator approval.
      footageApprovedAt: null,
    },
  };
}
