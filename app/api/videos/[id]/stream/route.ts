/**
 * GET /api/videos/[id]/stream
 *
 * Proxies the video from Supabase Storage through the app server.
 * Downloads the full file and streams it to the client.
 * Avoids CORS issues with signed storage URLs.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { downloadFile } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { storagePath: true, mimeType: true, sizeBytes: true },
  });

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  try {
    const blob = await downloadFile(video.storagePath);
    const buffer = Buffer.from(await blob.arrayBuffer());
    const totalSize = buffer.length;
    const rangeHeader = req.headers.get("range");

    let start = 0;
    let end = totalSize - 1;

    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        start = parseInt(match[1], 10);
        end = match[2] ? parseInt(match[2], 10) : totalSize - 1;
      }
    }

    const contentLength = end - start + 1;
    const slice = buffer.subarray(start, end + 1);

    const headers: Record<string, string> = {
      "Content-Type": video.mimeType,
      "Content-Length": String(contentLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
    };

    if (rangeHeader) {
      headers["Content-Range"] = `bytes ${start}-${end}/${totalSize}`;
    }

    return new NextResponse(slice, {
      status: rangeHeader ? 206 : 200,
      headers,
    });
  } catch (err) {
    console.error("[video/stream] Storage fetch failed:", err);
    return NextResponse.json({ error: "Failed to stream video" }, { status: 502 });
  }
}
