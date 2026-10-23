/**
 * GET  /api/videos/[id]/thumb — returns thumbnail URL (JPEG if generated, else video URL)
 * POST /api/videos/[id]/thumb — upload a JPEG thumbnail captured from the video player
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getPublicUrl, uploadBuffer } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { storagePath: true, thumbnailPath: true },
  });

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  if (!video.thumbnailPath) {
    return NextResponse.json({ url: null, hasThumbnail: false });
  }

  return NextResponse.json(
    { url: getPublicUrl(video.thumbnailPath), hasThumbnail: true },
    // SIBLING OF /api/videos/serve, found by sweeping for the same shape:
    // session-gated + owner-scoped (`findFirst` on `userId`), then cacheable.
    // `private` so no shared cache can replay one owner's thumbnail URL to the
    // next requester of the same `/api/videos/<id>/thumb`.
    { headers: { "Cache-Control": "private, max-age=86400" } },
  );
}

export async function POST(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { id: true, thumbnailPath: true },
  });

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  // Already has a thumbnail — skip
  if (video.thumbnailPath) {
    return NextResponse.json({ url: getPublicUrl(video.thumbnailPath) });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("thumb");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No thumbnail provided" }, { status: 400 });
    }

    const thumbPath = `thumbs/${userId!}/${id}.jpg`;
    const arrayBuffer = await (file as Blob).arrayBuffer();
    await uploadBuffer(thumbPath, Buffer.from(arrayBuffer), "image/jpeg");

    await prisma.video.update({
      where: { id },
      data: { thumbnailPath: thumbPath },
    });

    const url = getPublicUrl(thumbPath);
    return NextResponse.json({ url });
  } catch (err) {
    console.error("[Thumb] Upload failed:", err);
    return NextResponse.json({ error: "Thumbnail upload failed" }, { status: 500 });
  }
}
