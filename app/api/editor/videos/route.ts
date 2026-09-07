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
  // `allowIncompleteOnboarding` (2026-09-06): /editor/onboarding draws a work
  // card from this route, and gating it 403'd that card for every editor still
  // in onboarding. Widening nothing — an un-onboarded editor has no assignments,
  // so `creatorUserIds` is empty and the response is an empty list rather than
  // an error the page tells you to refresh away.
  const { creatorUserIds, hasOrgRelationship, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const students = await getEditorStudents(creatorUserIds);
  return NextResponse.json({ students, hasOrgRelationship });
}
