/**
 * Creator footage workflow — pure state machine for hand-off and feedback.
 *
 *   FILMING  --HAND_OFF-->         EDITING  (requires uploaded video)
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
 * ⛔ A deadline is NOT a publish gate. `lib/posts/editor-hold.ts` remains the
 * single authority on whether a post is held at an editor, and it reads none
 * of these columns.
 */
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

export interface FootageRowState {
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
    if (creativePhase !== "FILMING" && creativePhase !== "NOT_STARTED") {
      return {
        ok: false,
        status: 409,
        message: "Only a planned or filming video can be sent to your editor.",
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
