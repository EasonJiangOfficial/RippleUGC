/**
 * Pure decision helper for the planner's global Cmd+Z / Ctrl+Z "undo the
 * last row delete" shortcut. Extracted so the target-filtering rule (a text
 * input's own undo must win, never a row resurrection) can be unit-tested
 * without booting React — mirrors lib/planner/delete-decision.ts.
 */
export interface UndoShortcutEvent {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  /** The event target — only tagName/isContentEditable matter here. */
  readonly target: { tagName?: string; isContentEditable?: boolean } | null;
}

/**
 * True when `event` should trigger "undo the most recent planner delete".
 *
 * Cmd+Z on Mac / Ctrl+Z elsewhere, EXCLUDING Shift (leaves Cmd+Shift+Z free
 * for a future redo instead of silently eating it) and excluding any event
 * whose target is a text-editing surface — an input, a textarea, or a
 * contenteditable element — where Cmd+Z must perform the browser's native
 * text undo instead of resurrecting a deleted row.
 */
export function isUndoDeleteShortcut(event: UndoShortcutEvent): boolean {
  if (typeof event.key !== "string" || event.key.toLowerCase() !== "z") return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.shiftKey) return false;
  const target = event.target;
  if (target) {
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") {
      return false;
    }
    if (target.isContentEditable) return false;
  }
  return true;
}
