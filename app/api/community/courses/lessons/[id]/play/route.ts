/**
 * Signed playback URL for a lesson video (member only).
 *  - GET /api/community/courses/lessons/[id]/play   → { url }
 *
 * Resolves the lesson's community, requires the viewer be a member of it AND the
 * course be published, then returns a short-lived signed Supabase URL. The raw
 * storage path is never exposed.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getLessonForPlayback } from "@/lib/community/courses";
import { createSignedDownloadUrl } from "@/lib/storage";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const lesson = await getLessonForPlayback(id);
  // Serve whichever stored asset matches the lesson's content type (PDF lessons
  // sign pdfPath, video lessons sign videoPath). TEXT lessons carry no stored
  // asset — their body is returned inline in the member course tree.
  const path = lesson?.contentType === "PDF" ? lesson.pdfPath : lesson?.videoPath;
  if (!lesson || !lesson.module.course.published || !path) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const { error } = await requireCommunityMember(lesson.module.course.brandId);
  if (error) {
    // J3-2: collapse the impersonation community-MISMATCH 404 ("Community not
    // found") into the SAME lesson-not-found 404 body. Otherwise an impersonating
    // leader can distinguish "published lesson in another community" (the
    // reconcile 404) from "no such lesson" (the read-check 404) and enumerate
    // which opaque lesson ids are published in OTHER communities. The reconcile
    // mismatch is the ONLY 404 requireCommunityMember returns (401/403 are its
    // other outcomes), and it only ever fires while impersonating — so the 401
    // and the non-member 403 signals pass through unchanged.
    if (error.status === 404) {
      return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
    }
    return error;
  }

  const url = await createSignedDownloadUrl(path);
  return NextResponse.json({ url, contentType: lesson.contentType });
}
