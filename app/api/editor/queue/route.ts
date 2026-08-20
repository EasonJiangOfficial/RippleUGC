/**
 * GET /api/editor/queue — the ULTRA shared editor POOL read model (Inc 6b).
 *
 * Returns the org-wide AVAILABLE pool (any editor may Uber-accept) + this
 * editor's own CLAIMED tasks. AUTH-guarded by requireEditor (401 anon / 403
 * non-editor, DB-asserted). Org scope = EVERY seat the editor holds
 * (`brandIds`) — a platform-pool seat and a brand seat produce ONE merged
 * queue, per-seat paired so no org's tasks can be surfaced by another org's
 * memberships. The queue is NOT scoped to per-creator EditorAssignment (that's
 * the non-Ultra path). MONEY-FREE by the pool-queue field whitelist.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorPoolQueue } from "@/lib/editor/pool-queue";

export async function GET() {
  const { userId, brandIds, error } = await requireEditor();
  if (error) return error;

  const queue = await getEditorPoolQueue(userId, brandIds);
  return NextResponse.json(queue);
}
