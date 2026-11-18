/**
 * GET /api/videos/[id]/stream
 *
 * 302 to a presigned S3 GET (valid 6 h) for the signed-in owner's video.
 *
 * It used to download the WHOLE object into the function and slice it for
 * every Range request — a full S3 read, the full file in memory, and the bytes
 * billed as Fast Origin Transfer on every seek (2026-11-16, Vercel cost pass).
 * Now the browser follows the redirect and S3 answers Range/206 itself. The
 * bucket's CORS allows GET from the production origins with Content-Range and
 * Accept-Ranges exposed, so `VideoThumbnail`'s `crossOrigin="anonymous"` frame
 * capture still works there.
 *
 * 6 h, not the default 1 h: the <video> element keeps the redirected URL for
 * its later Range requests, so a player left open past the expiry 403s on play
 * or seek. `no-store`: the Location still expires, so neither the browser nor
 * the CDN may cache the redirect itself.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

const NO_STORE = { "Cache-Control": "private, no-store" };
const SIGNED_URL_TTL_S = 6 * 3600;

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { storagePath: true },
  });

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  try {
    const url = await createSignedDownloadUrl(video.storagePath, SIGNED_URL_TTL_S);
    return new NextResponse(null, { status: 302, headers: { Location: url, ...NO_STORE } });
  } catch (err) {
    console.error("[video/stream] presign failed:", err);
    return NextResponse.json({ error: "Failed to stream video" }, { status: 502 });
  }
}
