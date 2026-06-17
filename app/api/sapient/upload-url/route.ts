/**
 * POST /api/sapient/upload-url — presigned PUT (browser upload) + a presigned
 * GET (the public asset URL Sapient fetches; bucket isn't public). MAX/ADMIN
 * gated. The GET URL is valid 1h — plenty, since the scan is submitted right
 * after the upload and Sapient fetches within minutes.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSapientAccess } from "@/lib/sapient/access";
import {
  createSignedUploadUrl,
  createSignedDownloadUrl,
} from "@/lib/storage";

const schema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().max(120).optional(),
});

export async function POST(req: NextRequest) {
  const access = await requireSapientAccess();
  if (access.error) return access.error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const ext =
    parsed.data.filename.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") ||
    "mp4";
  const path = `sapient/${access.userId}/${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}.${ext}`;

  try {
    const [uploadUrl, publicUrl] = await Promise.all([
      createSignedUploadUrl(path, parsed.data.contentType),
      createSignedDownloadUrl(path, 3600),
    ]);
    return NextResponse.json({ uploadUrl, publicUrl, storagePath: path });
  } catch (err) {
    console.error("[sapient] upload-url failed:", err);
    return NextResponse.json(
      { error: "Could not prepare the upload" },
      { status: 500 },
    );
  }
}
