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
  if (!lesson || !lesson.module.course.published || !lesson.videoPath) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const { error } = await requireCommunityMember(lesson.module.course.brandId);
  if (error) return error;

  const url = await createSignedDownloadUrl(lesson.videoPath);
  return NextResponse.json({ url });
}
