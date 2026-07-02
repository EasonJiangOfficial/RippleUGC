/**
 * Signed upload URL for a lesson video (leader only).
 *  - POST /api/community/courses/lessons/[id]/upload-url   body: { contentType, ext? }
 *    → { uploadUrl, videoPath }
 *
 * The browser PUTs the file straight to Supabase Storage (private bucket), then
 * PATCHes `videoPath` (+ durationSec) onto the lesson. Ownership-checked.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import { requireCommunityLeader } from "@/lib/community/auth";
import { findOwnedLesson } from "@/lib/community/courses";
import { createSignedUploadUrl } from "@/lib/storage";

const schema = z.object({
  contentType: z
    .string()
    .max(100)
    .regex(
      /^(video\/|application\/pdf$)/,
      "Only video/* or application/pdf uploads are allowed",
    ),
  ext: z
    .string()
    .max(10)
    .regex(/^[a-z0-9]+$/i, "Invalid extension")
    .optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;

  if (!(await findOwnedLesson(communityId!, id))) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const isPdf = parsed.data.contentType === "application/pdf";
  const ext = parsed.data.ext ?? (isPdf ? "pdf" : parsed.data.contentType.split("/")[1] ?? "mp4");
  // Namespaced by community + lesson; a fresh uuid per upload so re-uploads
  // never collide and the old object can be cleaned up on PATCH.
  const path = `community-courses/${communityId}/${id}/${randomUUID()}.${ext}`;
  const uploadUrl = await createSignedUploadUrl(path, parsed.data.contentType);

  // `path` is the generic name; `videoPath` kept for backward compatibility with
  // existing video-upload callers.
  return NextResponse.json({ uploadUrl, path, videoPath: path });
}
