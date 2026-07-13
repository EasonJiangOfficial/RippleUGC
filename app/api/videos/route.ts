/**
 * GET /api/videos — list all videos for the authenticated user
 * DELETE /api/videos?id=xxx — delete a video and its storage object
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const videos = await prisma.video.findMany({
    where: { userId: userId! },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: {
      id: true,
      filename: true,
      storagePath: true,
      sizeBytes: true,
      mimeType: true,
      durationSec: true,
      createdAt: true,
    },
  });

  return NextResponse.json(
    videos.map((v) => ({ ...v, sizeBytes: v.sizeBytes.toString() }))
  );
}

async function deleteHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { id: true, storagePath: true, thumbnailPath: true },
  });
  if (!video) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await deleteStorageObject(video.storagePath);
  if (video.thumbnailPath) {
    await deleteStorageObject(video.thumbnailPath).catch(() => {});
  }
  await prisma.video.delete({ where: { id } });

  return NextResponse.json({ success: true });
}

export const DELETE = withJsonErrorBoundary("videos DELETE", deleteHandler);
