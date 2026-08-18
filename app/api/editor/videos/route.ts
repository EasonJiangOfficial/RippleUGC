/**
 * GET /api/editor/videos — the editor's assigned students and, for each, that
 * student's ScheduledPosts in the EDITING creative phase.
 *
 * Assignment-scoped: `requireEditor` resolves the caller's assigned
 * creatorUserIds and every query is bounded to that set. 401 for anonymous,
 * 403 for non-editors.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorStudents } from "@/lib/editor/videos";

export async function GET() {
  const { creatorUserIds, hasOrgRelationship, error } = await requireEditor();
  if (error) return error;

  const students = await getEditorStudents(creatorUserIds);
  return NextResponse.json({ students, hasOrgRelationship });
}
