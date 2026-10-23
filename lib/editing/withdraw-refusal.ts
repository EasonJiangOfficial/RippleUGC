/**
 * lib/editing/withdraw-refusal.ts — MAY THIS POST BE PULLED BACK FROM THE
 * EDITOR?
 *
 * The guard behind `POST /api/creator/editing-queue/[id]/withdraw`. It lives
 * in lib/ rather than in that route module because an App Router `route.ts`
 * may only export the HTTP verbs Next recognises — a named export beside them
 * turns `npx tsc --noEmit` red the moment a dev server compiles the route
 * (app/__tests__/page-module-export-surface.test.ts is the guard).
 *
 * Pure and synchronous on purpose: the route calls it on a row it has already
 * read, and its own test calls it on three fields and nothing else.
 */
import { isOutAtEditor, type EditorHoldRow } from "@/lib/posts/editor-hold";

/** The reason a row cannot be pulled back, or `null` when it can. */
export function withdrawRefusal(row: EditorHoldRow & {
  creativePhase: string;
  editorState: string;
  editedVideoId: string | null;
}): string | null {
  if (row.editedVideoId) {
    return "Your editor already sent a cut back. Use it, ask for changes, or keep your original.";
  }
  if (!isOutAtEditor(row)) {
    return "This post is not with your editor.";
  }
  if (row.editorState !== "NOT_STARTED") {
    return "Your editor has already started on this, so it cannot be pulled back.";
  }
  return null;
}
