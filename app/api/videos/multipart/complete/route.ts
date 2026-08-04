/**
 * POST /api/videos/multipart/complete
 *
 * Final step of the large-file upload: tell S3 to assemble the uploaded parts
 * into the object at the video's `storagePath`.
 *
 * OWNERSHIP: `storagePath` is read from the `Video` row, never accepted from
 * the request. The client sends only `videoId` + `uploadId`, and the row is
 * looked up scoped to the session user — so one user cannot complete (or even
 * name) another user's upload key.
 *
 * ETAGS ARE RESOLVED SERVER-SIDE. The client MAY send the ETags it read off its
 * part responses, but they are treated as a hint, not a requirement: a
 * cross-origin XHR can only read the `ETag` response header if the bucket's
 * CORS config lists it in `ExposeHeaders`, and when it does not, the browser
 * hands back `null` with no error at all. Trusting the client alone would make
 * this route's correctness depend on a bucket setting nobody can verify from
 * here. So whenever the supplied list is missing, short, or has a null/blank
 * entry, we call `ListParts` and use S3's own answer.
 *
 * On ANY failure the multipart upload is aborted before the error propagates —
 * abandoned parts bill indefinitely.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import {
  abortMultipartUpload,
  completeMultipartUpload,
  listMultipartParts,
  type CompletedPart,
} from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

const schema = z.object({
  videoId: z.string().min(1),
  uploadId: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().positive(),
        etag: z.string().nullable().optional(),
      }),
    )
    .optional(),
});

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { videoId, uploadId, parts: clientParts } = parsed.data;

  const video = await prisma.video.findFirst({
    where: { id: videoId, userId: userId! },
    select: { id: true, storagePath: true },
  });
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  try {
    // Use the client's ETags only when the list is complete and every entry is
    // a non-blank string; otherwise ask S3 (see the docblock on CORS).
    const usable: CompletedPart[] | null =
      clientParts && clientParts.length > 0
        ? clientParts.every((p) => typeof p.etag === "string" && p.etag.trim().length > 0)
          ? clientParts.map((p) => ({ partNumber: p.partNumber, etag: p.etag as string }))
          : null
        : null;

    const resolved = usable ?? (await listMultipartParts(video.storagePath, uploadId));
    if (resolved.length === 0) {
      return NextResponse.json(
        { error: "No uploaded parts found for this upload" },
        { status: 409 },
      );
    }

    // `completeMultipartUpload` re-sorts by part number — the browser uploads
    // parts concurrently, so its completion order is not part order and S3
    // rejects an out-of-order list with InvalidPartOrder.
    await completeMultipartUpload(video.storagePath, uploadId, resolved);
  } catch (err) {
    // Mandatory: an upload that failed to assemble still holds billable parts.
    // Wrapped so a failing abort cannot mask the real error.
    try {
      await abortMultipartUpload(video.storagePath, uploadId);
    } catch {
      /* best-effort; the bucket lifecycle rule is the backstop */
    }
    throw err;
  }

  return NextResponse.json({ videoId: video.id });
}

export const POST = withJsonErrorBoundary("videos/multipart/complete POST", postHandler);
