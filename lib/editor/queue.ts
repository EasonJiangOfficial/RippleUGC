/**
 * Editor queue — posts in the creator\'s EDITING phase, broken down by the
 * editor\'s own sub-workflow (NOT_STARTED / IN_PROGRESS). Editors never see
 * creator-side phases (Filming, Not started, etc.).
 */
import type { EditorState } from "./workflow";

/** Active editor-queue states (DONE rows leave EDITING on Finish → FEEDBACK). */
export const EDITOR_QUEUE_STATES = ["NOT_STARTED", "IN_PROGRESS"] as const;

export type EditorQueueStateKey = (typeof EDITOR_QUEUE_STATES)[number];

export const EDITOR_QUEUE_META: Record<
  EditorQueueStateKey,
  { label: string; colorClass: string }
> = {
  NOT_STARTED: {
    label: "Not started editing",
    colorClass: "bg-slate-400",
  },
  IN_PROGRESS: {
    label: "Editing",
    colorClass: "bg-indigo-500",
  },
};

export type EditorQueueSnapshot = Record<EditorQueueStateKey, number>;

export function emptyEditorQueueSnapshot(): EditorQueueSnapshot {
  return { NOT_STARTED: 0, IN_PROGRESS: 0 };
}

/** Sum of active EDITING-phase work items in the editor queue. */
export function editorQueueTotal(snapshot: EditorQueueSnapshot): number {
  return EDITOR_QUEUE_STATES.reduce((n, key) => n + snapshot[key], 0);
}

/** Bucket EDITING-phase rows by editorState (ignores unknown / DONE). */
export function buildEditorQueueSnapshot(
  rows: readonly { editorState: string }[],
): EditorQueueSnapshot {
  const snap = emptyEditorQueueSnapshot();
  for (const row of rows) {
    const state = row.editorState as EditorState;
    if (state === "NOT_STARTED" || state === "IN_PROGRESS") {
      snap[state] += 1;
    }
  }
  return snap;
}
