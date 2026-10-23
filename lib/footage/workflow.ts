/**
 * Creator footage workflow — pure state machine for hand-off and feedback.
 *
 *   any column --HAND_OFF-->       EDITING  (requires footage, refused only
 *                                            while a job is already out)
 *   FEEDBACK --APPROVE-->          FEEDBACK  (stamped footageApprovedAt)
 *   FEEDBACK --REQUEST_REVISION--> EDITING  (editor sub-state reset)
 *
 * POSTED is only set by the publish worker once a video is live — never here.
 *
 * MONEY-FREE: only creativePhase + editor workflow stamps + approval timestamp.
 *
 * ── THE EDITOR CLOCKS RIDE ALONG IN THE PATCH ──────────────────────────────
 * HAND_OFF starts the CLAIM clock and REQUEST_REVISION starts a fresh DELIVERY
 * clock (lib/editor/deadlines.ts). Both are plain fields on the patch this
 * module already returns, so every caller that spreads `plan.patch` into its
 * Prisma write (app/api/posts/[id]/route.ts, lib/va/brand-decision.ts) stamps
 * them with NO diff of its own.
 *
 * ⛔ `lib/posts/editor-hold.ts` remains the single authority on whether a post
 * is held at an editor; these clocks ARE its named-job signal.
 *
 * HAND_OFF never reads the column (owner, 2026-10-13: Editing is "just a
 * stage"). A creator may drag a card into Editing by hand and still send it.
 */
import {
  hasOpenPaidEditRequest,
  hasUnacceptedEdit,
  isOutAtEditor,
  type EditorHoldRow,
} from "@/lib/posts/editor-hold";
import {
  handOffDeadlinePatch,
  revisionDeadlinePatch,
  type EditDeadlinePatch,
} from "@/lib/editor/deadlines";

export const FOOTAGE_ACTIONS = [
  "HAND_OFF",
  "APPROVE",
  "REQUEST_REVISION",
] as const;

export type FootageAction = (typeof FOOTAGE_ACTIONS)[number];

/**
 * The job fields (clocks, open requests, delivered cut) come from
 * {@link EditorHoldRow}. HAND_OFF refuses on them; a caller that omits them
 * reads as "no job", so the HAND_OFF caller must pass them.
 */
export interface FootageRowState extends EditorHoldRow {
  creativePhase: string;
  editorState: string;
  hasVideo: boolean;
  footageApprovedAt?: Date | string | null;
  editRevisionCount?: number;
}

export interface FootageTransitionPatch extends EditDeadlinePatch {
  creativePhase?: "EDITING";
  editorState?: "NOT_STARTED";
  editStartedAt?: null;
  editDoneAt?: null;
  editedByUserId?: null;
  editRevisionCount?: number;
}

export type FootageTransitionPlan =
  | {
      ok: true;
      patch: FootageTransitionPatch;
      notifyEditors: boolean;
      setFootageApproved?: boolean;
      clearFootageApproved?: boolean;
    }
  | { ok: false; status: 409; message: string };

/**
 * `now` is injected so the deadline stamps stay testable; it defaults to the
 * wall clock, which is what every existing caller (none of which passes it)
 * keeps getting.
 */
export function planFootageTransition(
  current: FootageRowState,
  action: FootageAction,
  now: Date = new Date(),
): FootageTransitionPlan {
  const { creativePhase, editorState, hasVideo, footageApprovedAt, editRevisionCount } = current;

  if (action === "HAND_OFF") {
    if (isOutAtEditor(current)) {
      return {
        ok: false,
        status: 409,
        message: "These clips are already with your editor.",
      };
    }
    if (hasOpenPaidEditRequest(current)) {
      return {
        ok: false,
        status: 409,
        message: "These clips are already with Ripple editors.",
      };
    }
    if (hasUnacceptedEdit(current)) {
      return {
        ok: false,
        status: 409,
        message: "Your editor sent a finished video back. Use it, keep your original, or ask for a revision first.",
      };
    }
    // A finished round goes back through REQUEST_REVISION. A fresh send would
    // reset editRevisionCount to 0 and the next revision would reuse round 1's
    // PostRevisionEvent / PostEditDelivery keys (P2002 → "already sent").
    if (editorState === "DONE") {
      return {
        ok: false,
        status: 409,
        message: "Your editor already finished this video. Ask them for changes instead.",
      };
    }
    if (!hasVideo) {
      return {
        ok: false,
        status: 409,
        message: "Upload your clips before sending them to your editor.",
      };
    }
    return {
      ok: true,
      patch: {
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editRevisionCount: 0,
        ...handOffDeadlinePatch(now),
      },
      notifyEditors: true,
      clearFootageApproved: true,
    };
  }

  if (action === "APPROVE") {
    if (creativePhase !== "FEEDBACK") {
      return {
        ok: false,
        status: 409,
        message: "Only a video awaiting your feedback can be approved.",
      };
    }
    if (footageApprovedAt) {
      return { ok: true, patch: {}, notifyEditors: false };
    }
    return {
      ok: true,
      patch: {},
      notifyEditors: false,
      setFootageApproved: true,
    };
  }

  if (creativePhase !== "FEEDBACK") {
    return {
      ok: false,
      status: 409,
      message: "Only a video in the Feedback phase can be sent back for revision.",
    };
  }
  if (editorState !== "DONE") {
    return {
      ok: false,
      status: 409,
      message: "Editor has not finished this video yet.",
    };
  }
  return {
    ok: true,
    patch: {
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
      editStartedAt: null,
      editDoneAt: null,
      editedByUserId: null,
      editRevisionCount: (editRevisionCount ?? 0) + 1,
      ...revisionDeadlinePatch(now),
    },
    notifyEditors: true,
    clearFootageApproved: true,
  };
}
