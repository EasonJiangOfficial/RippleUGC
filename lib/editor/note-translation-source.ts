import { requireEditor } from "@/lib/editor/auth";
import { getEditorRequestQueue } from "@/lib/editor/request-queue";
import { getEditorPlanner } from "@/lib/editor/planner";

export type EditorNoteSource = { kind: "request" | "post"; id: string; field: "original" | "revision" };

/** Use the same fresh, scoped projections that show the original text. Never
 * accept client note bodies or grant translation access from a cached result. */
export async function loadEditorNote(source: EditorNoteSource) {
  const editor = await requireEditor();
  if (editor.error) return { error: editor.error };
  let original: string | null | undefined;
  if (source.kind === "request") {
    const queue = await getEditorRequestQueue(editor.userId, editor.brandId);
    const row = [...queue.available, ...queue.claimed, ...queue.delivered, ...queue.lapsed].find((item) => item.id === source.id);
    if (!row) return { error: Response.json({ error: "Not found" }, { status: 404 }) };
    original = source.field === "original" ? row.notes : row.latestRevisionNote;
  } else {
    if (source.field !== "revision") return { error: Response.json({ error: "Not found" }, { status: 404 }) };
    const planner = await getEditorPlanner(editor.creatorUserIds);
    const row = planner.posts.find((item) => item.id === source.id);
    if (!row) return { error: Response.json({ error: "Not found" }, { status: 404 }) };
    original = row.latestRevisionNote;
  }
  return { userId: editor.userId, original: original ?? "" };
}
