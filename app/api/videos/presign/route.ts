/**
 * POST /api/videos/presign
 *
 * Step 1 of the upload flow.
 * Client sends { filename, contentType, sizeBytes } and receives a
 * signed Supabase Storage upload URL + the videoId to reference after upload.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { createSignedUploadUrl } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { canUploadVideo, incrementUploadCount } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

const ALLOWED_MIME = ["video/mp4", "video/quicktime", "video/x-msvideo", "video/webm"];
const MAX_SIZE = 500 * 1024 * 1024; // 500 MB

const schema = z.object({
  filename: z.string().min(1),
  contentType: z.string(),
  sizeBytes: z.number().int().positive(),
});

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`presign:${userId}`, { maxRequests: 20, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many upload requests. Please slow down." }, { status: 429 });
  }

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { filename, contentType, sizeBytes } = parsed.data;

  if (!ALLOWED_MIME.includes(contentType)) {
    return NextResponse.json({ error: "Unsupported video format" }, { status: 415 });
  }
  if (sizeBytes > MAX_SIZE) {
    return NextResponse.json({ error: "File exceeds 500 MB limit" }, { status: 413 });
  }

  // Enforce daily upload limit (shares the posts/day cap: 3 Free / 10 Pro /
  // 25 Max / active trial = Max).
  const uploadCheck = await canUploadVideo(userId!);
  if (!uploadCheck.allowed) {
    return NextResponse.json({ error: uploadCheck.reason }, { status: 429 });
  }

  const videoId = createId();
  const ext = filename.split(".").pop() ?? "mp4";
  const storagePath = `${userId!}/${videoId}.${ext}`;

  // Pre-create the video record so we have an ID to reference
  await prisma.video.create({
    data: {
      id: videoId,
      userId: userId!,
      filename,
      storagePath,
      sizeBytes: BigInt(sizeBytes),
      mimeType: contentType,
    },
  });

  const uploadUrl = await createSignedUploadUrl(storagePath);

  // Track the upload against the daily limit
  await incrementUploadCount(userId!);

  return NextResponse.json({ videoId, uploadUrl });
}

export const POST = withJsonErrorBoundary("videos/presign POST", postHandler);
