/**
 * POST /api/sapient/upload-url — presigned PUT (browser upload) + a presigned
 * GET (the public asset URL Sapient fetches; bucket isn't public). MAX/ADMIN
 * gated. The GET URL is valid 1h — plenty, since the scan is submitted right
 * after the upload and Sapient fetches within minutes.
 *
 * KNOWN GAP (task #131): `POST /api/sapient/scans` (the confirm step) never
 * receives this route's `storagePath` at all — the client
 * (`components/sapient/VideoFeedback.tsx`) only forwards the presigned
 * `publicUrl` as `videoUrl`, so there is no key for a `headObject`
 * re-verify to check. Threading `storagePath` through the scan-submit schema
 * and UI is a real (if small) plumbing change beyond a caller-level
 * signature-binding fix, so it's flagged rather than silently done or
 * silently skipped. The signature binding below still closes the size vector
 * for THIS route's own upload when a caller supplies `sizeBytes`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSapientAccess } from "@/lib/sapient/access";
import {
  createSignedUploadUrl,
  createSignedDownloadUrl,
} from "@/lib/storage";

/**
 * Task #131 — UNCONFIRMED DEFAULT, needs an owner decision. This route never
 * had ANY server-side size cap (the client didn't even declare a size), so
 * there is no pre-existing number to reuse. 500 MB mirrors the general video
 * upload cap (`app/api/videos/presign` — `MAX_SIZE`) as a reasonable ceiling
 * for a scan clip; this is MAX/ADMIN-gated and monthly-scan-capped, so the
 * blast radius of getting this wrong is smaller than a public upload path,
 * but the number itself is a guess, not a validated requirement.
 */
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

const schema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().max(120).optional(),
  sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES).optional(),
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
    // Task #131: bind the declared size into the signature when the caller
    // supplies one, closing the "declare small, PUT huge" vector for the
    // callers that do send `sizeBytes`. Kept optional (rather than required)
    // so an existing/old client omitting it still gets a working URL —
    // see `createSignedUploadUrl`'s docblock on backward compatibility.
    const [uploadUrl, publicUrl] = await Promise.all([
      createSignedUploadUrl(path, parsed.data.contentType, parsed.data.sizeBytes),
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
