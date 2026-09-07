import { editorHoldReason, type EditorHoldRow } from "./editor-hold";

/** Approval is about an attached finished cut, never missing or pending footage. */
export function isApprovalVideoReady(row: EditorHoldRow): boolean {
  return Boolean(row.videoId) && editorHoldReason(row) === null;
}

export const APPROVAL_VIDEO_NOT_READY =
  "The final video must be delivered and attached before this post can be approved.";
