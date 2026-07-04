/**
 * Creator footage workflow — pure state machine for hand-off and feedback.
 *
 *   FILMING  --HAND_OFF-->         EDITING  (requires uploaded video)
 *   FEEDBACK --APPROVE-->          POSTED   ("finished" review)
 *   FEEDBACK --REQUEST_REVISION--> EDITING  (editor sub-state reset)
 *
 * MONEY-FREE: only creativePhase + editor workflow stamps.
 */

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
}

export interface FootageTransitionPatch {
  creativePhase?: "EDITING" | "POSTED";
  editorState?: "NOT_STARTED";
  editStartedAt?: null;
  editDoneAt?: null;
  editedByUserId?: null;
}

export type FootageTransitionPlan =
  | { ok: true; patch: FootageTransitionPatch; notifyEditors: boolean }
  | { ok: false; status: 409; message: string };

export function planFootageTransition(
  current: FootageRowState,
  action: FootageAction,
): FootageTransitionPlan {
  const { creativePhase, editorState, hasVideo } = current;

  if (action === "HAND_OFF") {
    if (creativePhase !== "FILMING") {
      return {
        ok: false,
        status: 409,
        message: "Only a video in the Filming phase can be handed off for editing.",
      };
    }
    if (!hasVideo) {
      return {
        ok: false,
        status: 409,
        message: "Upload your raw footage before handing off for editing.",
      };
    }
    return {
      ok: true,
      patch: { creativePhase: "EDITING", editorState: "NOT_STARTED" },
      notifyEditors: true,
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
    return {
      ok: true,
      patch: { creativePhase: "POSTED" },
      notifyEditors: false,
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
    },
    notifyEditors: true,
  };
}
