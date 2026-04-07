/**
 * GET /api/videos/[id]/thumb
 *
 * Returns a proxy URL for the video (public bucket, no signed URL needed).
 * Responds as JSON { url } so the client can use it in a <video> tag.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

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

  const path = video.thumbnailPath ?? video.storagePath;
  const proxyUrl = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION ?? "us-east-1"}.amazonaws.com/${path}`;

  return NextResponse.json(
    { url: proxyUrl },
    {
      headers: {
        "Cache-Control": "public, max-age=86400",
      },
    },
  );
}
