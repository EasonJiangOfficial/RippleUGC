/**
 * POST /api/videos/from-drive
 *
 * Accept a Google Drive share link, download the file server-side,
 * upload it to Supabase Storage, and return the videoId.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { uploadBuffer } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { assertCompleteVideoDownload } from "@/lib/posting/video-download-integrity";

const MAX_SIZE = 500 * 1024 * 1024; // 500 MB

const schema = z.object({
  driveUrl: z.string().url(),
});

/**
 * Extract a direct-download URL from various Google Drive link formats:
 *  - https://drive.google.com/file/d/FILE_ID/view?...
 *  - https://drive.google.com/open?id=FILE_ID
 *  - https://drive.google.com/uc?id=FILE_ID&export=download
 */
function toDirectDownloadUrl(url: string): string | null {
  let fileId: string | null = null;

  // /file/d/FILE_ID/
  const fileMatch = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileMatch) {
    fileId = fileMatch[1];
  }

  // ?id=FILE_ID
  if (!fileId) {
    try {
      const parsed = new URL(url);
      fileId = parsed.searchParams.get("id");
    } catch {
      // ignore
    }
  }

  if (!fileId) return null;

  return `https://drive.google.com/uc?export=download&id=${fileId}`;
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Rate-limit the single-link importer. Each call does an unbounded
  // up-to-500MB server-side download + Supabase upload, so without a cap a
  // user could loop it to drive storage/egress cost. Keyed on the user (not
  // the plan) and sized like the sibling reference-video/from-url importer
  // (10/min) — the batch route gates separately at 5/hour.
  const rl = await checkRateLimit(`drive-import:${userId}`, { maxRequests: 10, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "You're importing from Drive too quickly. Please try again in a minute." },
      { status: 429 },
    );
  }

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { driveUrl } = parsed.data;
  const downloadUrl = toDirectDownloadUrl(driveUrl);
  if (!downloadUrl) {
    return NextResponse.json(
      { error: "Could not extract a file ID from that Google Drive link. Make sure it's a valid share link." },
      { status: 400 }
    );
  }

  try {
    // Download from Google Drive (follows redirects)
    const driveRes = await fetch(downloadUrl, { redirect: "follow" });

    if (!driveRes.ok) {
      return NextResponse.json(
        { error: `Google Drive returned ${driveRes.status}. Make sure the file is publicly accessible (Anyone with the link).` },
        { status: 400 }
      );
    }

    const contentType = driveRes.headers.get("content-type") ?? "video/mp4";
    const contentLength = driveRes.headers.get("content-length");

    if (contentLength && parseInt(contentLength) > MAX_SIZE) {
      return NextResponse.json(
        { error: "File exceeds 500 MB limit" },
        { status: 413 }
      );
    }

    // Read the full body as a buffer
    const buffer = Buffer.from(await driveRes.arrayBuffer());

    if (buffer.length > MAX_SIZE) {
      return NextResponse.json(
        { error: "File exceeds 500 MB limit" },
        { status: 413 }
      );
    }

    if (buffer.length === 0) {
      return NextResponse.json(
        { error: "Downloaded file is empty. Check that the Drive link is correct and publicly shared." },
        { status: 400 }
      );
    }

    // Reject truncated transfers / HTML error pages disguised as a video so a
    // corrupt file is never stored (it would only fail later at publish with a
    // cryptic "moov atom not found").
    try {
      assertCompleteVideoDownload(buffer, {
        expectedBytes: contentLength ? parseInt(contentLength) : null,
        filename: "the Drive file",
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Downloaded file is invalid." },
        { status: 400 }
      );
    }

    // Determine extension from content type
    const extMap: Record<string, string> = {
      "video/mp4": "mp4",
      "video/quicktime": "mov",
      "video/webm": "webm",
      "video/x-msvideo": "avi",
    };
    const ext = extMap[contentType] ?? "mp4";
    const videoId = createId();
    const filename = `drive-import-${videoId}.${ext}`;
    const mimeType = contentType.startsWith("video/") ? contentType : "video/mp4";
    const storagePath = `${userId!}/${videoId}.${ext}`;

    // Upload to Supabase Storage
    await uploadBuffer(storagePath, buffer, mimeType);

    // Create video record
    await prisma.video.create({
      data: {
        id: videoId,
        userId: userId!,
        filename,
        storagePath,
        sizeBytes: BigInt(buffer.length),
        mimeType,
      },
    });

    return NextResponse.json({ videoId });
  } catch (err) {
    console.error("[from-drive] Error:", err);
    return NextResponse.json(
      { error: "Failed to download from Google Drive. Please try again." },
      { status: 500 }
    );
  }
}
