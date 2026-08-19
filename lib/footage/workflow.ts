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
  footageApprovedAt?: Date | string | null;
  editRevisionCount?: number;
}

export interface FootageTransitionPatch {
  creativePhase?: "EDITING";
  editorState?: "NOT_STARTED";
  editStartedAt?: null;
  editDoneAt?: null;
  editedByUserId?: null;
  editRevisionCount?: number;
  /**
   * REQUEST_REVISION only — UNHOOK THE REJECTED CUT.
   *
   * Leaving it set publishes the video the creator just asked to be remade.
   * The route's phase flip to EDITING holds the row (reason 1 of
   * lib/posts/editor-hold.ts) only until the editor finishes the NEXT round —
   * and FINISH accepts NO file (the cut may go over by Drive, see
   * app/api/editor/videos/[id]/route.ts). On that path the phase flips back to
   * FEEDBACK with the OLD `editedVideoId` still sitting there. If the creator
   * had already pressed "Use this video", `videoId === editedVideoId`, so
   * `hasUnacceptedEdit` is false, nothing holds the row, and Ripple publishes
   * the rejected cut at its scheduled time with no warning.
   *
   * The caller additionally clears `videoId` when it IS the rejected cut. It
   * cannot be done here: this function is pure and does not know the ids.
   */
  editedVideoId?: null;
  editorDeliveredAt?: null;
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

export function planFootageTransition(
  current: FootageRowState,
  action: FootageAction,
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
      patch: { creativePhase: "EDITING", editorState: "NOT_STARTED", editRevisionCount: 0 },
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
      // See FootageTransitionPatch.editedVideoId: without this a remake can
      // publish the exact cut the creator rejected.
      editedVideoId: null,
      editorDeliveredAt: null,
    },
    notifyEditors: true,
    clearFootageApproved: true,
  };
}
