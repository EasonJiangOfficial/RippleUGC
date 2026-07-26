/**
 * Signed playback URL for one of a lesson's stored assets (member only).
 *  - GET /api/community/courses/lessons/[id]/play?asset=video|pdf → { url, asset }
 *
 * Resolves the lesson's community, requires the viewer be a member of it AND the
 * course be published, then returns a short-lived signed Supabase URL. The raw
 * storage path is never exposed.
 *
 * `asset` became necessary on 2026-07-24: a lesson may now hold a video AND a
 * PDF at the same time, so "the lesson's asset" is no longer a single thing.
 * Omitting it keeps the historical behaviour — prefer the video, fall back to
 * the PDF — so an un-updated caller still gets something sensible. Text carries
 * no stored asset; its body is returned inline in the member course tree.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getLessonForPlayback } from "@/lib/community/courses";
import { createSignedDownloadUrl } from "@/lib/storage";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const lesson = await getLessonForPlayback(id);
  // EXISTENCE check only — deliberately NOT the per-asset check, which happens
  // after membership below. Resolving `?asset=` up here would let one lesson id
  // return two DISTINGUISHABLE answers to a non-member (404 for `asset=pdf`,
  // something else for `asset=video`), turning the query parameter into an
  // oracle for which formats a lesson in ANOTHER community holds — a strictly
  // wider leak than the J3-2 existence oracle this route already had to close.
  if (!lesson || !lesson.module.course.published) {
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

  // Only now — for a PROVEN member of this lesson's community — resolve which
  // stored asset was asked for. A miss here is a plain 404 and reveals nothing
  // the member couldn't already see in their own course tab.
  const requested = new URL(req.url).searchParams.get("asset");
  const asset: "video" | "pdf" =
    requested === "pdf"
      ? "pdf"
      : requested === "video"
        ? "video"
        : lesson.videoPath
          ? "video"
          : "pdf";
  const path = asset === "pdf" ? lesson.pdfPath : lesson.videoPath;
  if (!path) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const url = await createSignedDownloadUrl(path);
  return NextResponse.json({ url, asset });
}
