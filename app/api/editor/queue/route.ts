/**
 * GET /api/editor/queue — the ULTRA shared editor POOL read model (Inc 6b).
 *
 * Returns the org-wide AVAILABLE pool (any editor may Uber-accept) + this
 * editor's own CLAIMED tasks. AUTH-guarded by requireEditor (401 anon / 403
 * non-editor, DB-asserted). Org scope = the acting editor's `brandId`; the
 * queue is NOT scoped to per-creator EditorAssignment (that's the non-Ultra
 * path). MONEY-FREE by the pool-queue field whitelist.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorPoolQueue } from "@/lib/editor/pool-queue";

export async function GET() {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const queue = await getEditorPoolQueue(userId, brandId);
  return NextResponse.json(queue);
}
