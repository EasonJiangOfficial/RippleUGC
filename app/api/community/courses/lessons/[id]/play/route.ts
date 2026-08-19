/**
 * Signed playback URL for one of a lesson's stored assets (member only).
 *  - GET /api/community/courses/lessons/[id]/play?asset=video|pdf → { url, asset }
 *
 * Resolves the lesson's community, requires the viewer be a member of it AND the
 * course be published, then returns a short-lived signed Supabase URL. The raw
 * storage path is never exposed.
 *
 * VIDEO is served from the transcoded web rendition when one exists and from the
 * ORIGINAL otherwise — in flight, skipped, failed, or a pre-transcoder lesson.
 * The fallback is unconditional by design; see the comment at the resolution
 * site below.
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
import { memberBlockForCourseKind, navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { createSignedDownloadUrl } from "@/lib/storage";
import { resolveLessonVideoPlayback } from "@/lib/community/lesson-transcode";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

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

  // `block: "course"` — the manager may switch the Course block off for members
  // (owner, 2026-08-08). This route hands out SIGNED ASSET URLs, so it is the
  // one that most needs the gate: a hidden Course must not remain playable by a
  // member who kept a lesson URL. Checked after membership inside the guard, so
  // a non-member never learns the block state. See lib/org/member-blocks.ts.
  const { memberId, error } = await requireCommunityMember(lesson.module.course.brandId, {
    block: memberBlockForCourseKind(lesson.module.course.kind),
  });
  if (error) {
    // J3-2: collapse EVERY 404 requireCommunityMember can return into the SAME
    // lesson-not-found body. Otherwise an impersonating leader can distinguish
    // "published lesson in another community" (the reconcile 404) from "no such
    // lesson" (the read-check 404) and enumerate which opaque lesson ids are
    // published in OTHER communities. Two 404s now flow through here — the
    // impersonation reconcile mismatch and the `course_hidden` block gate — and
    // collapsing both is required, not optional: a distinguishable
    // `course_hidden` would turn this route into an oracle for which OTHER
    // communities have hidden their course. The 401 and the non-member 403
    // signals pass through unchanged.
    if (error.status === 404) {
      return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
    }
    return error;
  }

  // Org-wide MASTER gate — outranks the member block above. Same 404 shape as
  // the existence check so this stays indistinguishable to a non-member.
  const disabled = await refuseHiddenNavFeature(
    lesson.module.course.brandId,
    memberId!,
    navFeatureKeyForCourseKind(lesson.module.course.kind),
  );
  if (disabled) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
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
  // VIDEO: prefer the transcoded web rendition, fall back to the original.
  //
  // This is the whole student-facing half of lesson transcoding, and the
  // fallback is the load-bearing part. A lesson whose transcode is still in
  // flight, was skipped, failed, or predates the feature entirely has NO
  // rendition — and every one of those cases serves the original, exactly as
  // before. There is deliberately no "processing" state: a lesson that plays
  // nothing is worse than one that plays a big file, and the leader may have
  // uploaded it minutes before class. See resolveLessonVideoPlayback in
  // lib/community/lesson-transcode.ts for the full rationale.
  //
  // The response SHAPE is unchanged. A `rendition: true` flag was considered
  // and dropped as redundant surface — the signed URL already carries the
  // object key, so which one was served is observable without a new field, and
  // every existing client keeps working untouched.
  const path =
    asset === "pdf" ? lesson.pdfPath : resolveLessonVideoPlayback(lesson).path;
  if (!path) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const url = await createSignedDownloadUrl(path);
  return NextResponse.json({ url, asset });
}
