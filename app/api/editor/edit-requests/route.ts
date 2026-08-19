/**
 * GET /api/editor/edit-requests - the assigned editor's board of creator edit
 * requests, with a short-lived download link per raw clip.
 *
 * Scope is `requireEditor()` and nothing else: the per-seat double-scoped union
 * of this editor's assigned students, AND the per-seat org fence on the request
 * itself (`brandIds`). There is no id in the payload for a caller to
 * substitute.
 *
 * MONEY-FREE: no pay, earnings or credit field is read or returned.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { listEditorEditRequests } from "@/lib/editing/editor-requests";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function getHandler() {
  const { userId, creatorUserIds, brandIds, error } = await requireEditor();
  if (error) return error;

  const requests = await listEditorEditRequests(
    userId!,
    creatorUserIds!,
    brandIds!,
  );
  return NextResponse.json({ requests });
}

export const GET = withJsonErrorBoundary("editor/edit-requests GET", getHandler);
