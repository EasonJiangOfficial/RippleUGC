/**
 * GET /api/editor/planner — the editor's restricted, read-mostly post planner.
 *
 * Returns `{ campaigns, posts }` in the reused-planner wire shape, scoped to the
 * editor's assigned students' EDITING-phase posts (see lib/editor/planner.ts).
 *
 * SECURITY:
 *   - AUTH: requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   - IDOR: the projection is bounded to requireEditor()'s creatorUserIds — a
 *     post outside the editor's assignments, or in any phase other than EDITING
 *     (incl. NOT_STARTED), can never be returned.
 *   - MONEY-SAFETY: the payload carries no hashtags, no connected accounts /
 *     tokens, and no pay/earnings field (stripped at the projection layer).
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorPlanner } from "@/lib/editor/planner";

export async function GET(req: Request) {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const creatorId = new URL(req.url).searchParams.get("creatorId");
  let scopedIds = creatorUserIds;
  if (creatorId) {
    if (!creatorUserIds.includes(creatorId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    scopedIds = [creatorId];
  }

  const planner = await getEditorPlanner(scopedIds, userId);
  return NextResponse.json(planner);
}
