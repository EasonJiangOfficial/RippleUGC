/**
 * GET /api/videos/[id]/thumb
 *
 * Returns a signed URL for the video thumbnail (or video itself as fallback).
 * Responds as JSON { url } so the client can use it in an <img> tag.
 * Response is cached for 50 minutes (signed URLs last 60 min).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";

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

  try {
    const path = video.thumbnailPath ?? video.storagePath;
    const signedUrl = await createSignedDownloadUrl(path);

    return NextResponse.json(
      { url: signedUrl },
      {
        headers: {
          "Cache-Control": "private, max-age=3000",
        },
      },
    );
  } catch (err) {
    console.error("[video/thumb] Failed to create signed URL:", err);
    return NextResponse.json(
      { error: "Failed to generate thumbnail URL" },
      { status: 502 },
    );
  }
}
