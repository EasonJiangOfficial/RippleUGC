/**
 * POST /api/videos/multipart/create
 *
 * Step 1 of the LARGE-file upload flow, and the exact counterpart of
 * `POST /api/videos/presign` (which stays the path for small files — see
 * `MULTIPART_THRESHOLD_BYTES`).
 *
 * Why it exists: the single presigned PUT sends the whole file on one TCP
 * stream, which is capped by the bandwidth-delay product rather than by the
 * user's line speed. This route begins an S3 multipart upload and returns one
 * presigned `UploadPart` URL per part so the browser can send several parts
 * concurrently.
 *
 * SECURITY — this route is NOT a lighter-weight alternative to presign, and
 * must never become one. It is equally reachable by any authenticated client,
 * so it repeats every guard presign has, against the SAME shared constants
 * (`lib/videos/upload-limits`) and the SAME rate-limit bucket:
 *
 *  - `checkRateLimit` on the `presign:` key — deliberately the same key, so a
 *    client cannot double its upload budget by alternating between the two
 *    routes.
 *  - `ALLOWED_VIDEO_MIME` / `MAX_VIDEO_SIZE_BYTES` (500 MB), identical.
 *  - `canUploadVideo` + `incrementUploadCount` — the per-plan daily gate. An
 *    upload route that skipped this would let any user bypass their plan
 *    entirely.
 *  - Task #131: every returned part URL binds that part's EXACT byte length
 *    into its signature (`createSignedPartUploadUrl`), so the declared
 *    `sizeBytes` is enforced by S3 per part. Without this, handing out 32 part
 *    URLs would be a wide-open bypass of the 500 MB cap that #131 closed for
 *    the single-PUT path.
 *
 * COST: the parts of an incomplete multipart upload are billed until the upload
 * is completed or aborted, so the client MUST call ../abort on cancel and on
 * unrecoverable error. See the note in `abortMultipartUpload` for the bucket
 * lifecycle rule that backstops clients that simply vanish.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import {
  abortMultipartUpload,
  createMultipartUpload,
  createSignedPartUploadUrl,
} from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { canUploadVideo, incrementUploadCount } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import {
  isAllowedVideoMime,
  MAX_VIDEO_SIZE_BYTES,
  MAX_VIDEO_SIZE_LABEL,
} from "@/lib/videos/upload-limits";
import { choosePartSize, planParts } from "@/lib/upload/part-plan";

const schema = z.object({
  filename: z.string().min(1),
  contentType: z.string(),
  sizeBytes: z.number().int().positive(),
});

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // SAME bucket as /api/videos/presign on purpose — see the docblock.
  const rl = await checkRateLimit(`presign:${userId}`, { maxRequests: 20, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many upload requests. Please slow down." },
      { status: 429 },
    );
  }

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { filename, contentType, sizeBytes } = parsed.data;

  if (!isAllowedVideoMime(contentType)) {
    return NextResponse.json({ error: "Unsupported video format" }, { status: 415 });
  }
  if (sizeBytes > MAX_VIDEO_SIZE_BYTES) {
    return NextResponse.json(
      { error: `File exceeds ${MAX_VIDEO_SIZE_LABEL} limit` },
      { status: 413 },
    );
  }

  // Per-plan daily cap (3 Free / 10 Pro / 25 Max / active trial = Max).
  const uploadCheck = await canUploadVideo(userId!);
  if (!uploadCheck.allowed) {
    return NextResponse.json({ error: uploadCheck.reason }, { status: 429 });
  }

  const videoId = createId();
  const ext = filename.split(".").pop() ?? "mp4";
  const storagePath = `${userId!}/${videoId}.${ext}`;

  // Mirrors presign: pre-create the row so the client has an id to attach.
  // ../abort deletes this row again when the user cancels, so a cancelled
  // upload does not leave a dangling Video pointing at a key that never
  // materialised.
  await prisma.video.create({
    data: {
      id: videoId,
      userId: userId!,
      filename,
      storagePath,
      sizeBytes: BigInt(sizeBytes),
      mimeType: contentType,
    },
  });

  const uploadId = await createMultipartUpload(storagePath, contentType);

  // The plan comes from the SHARED planner and is returned in full, so the
  // browser slices exactly the ranges whose lengths were signed here. A
  // one-byte disagreement would fail every part with SignatureDoesNotMatch.
  const partSize = choosePartSize(sizeBytes);
  const plan = planParts(sizeBytes, partSize);

  let parts;
  try {
    parts = await Promise.all(
      plan.map(async (p) => ({
        partNumber: p.partNumber,
        start: p.start,
        end: p.end,
        url: await createSignedPartUploadUrl(storagePath, uploadId, p.partNumber, p.length),
      })),
    );
  } catch (err) {
    // Never leave a started multipart upload behind on a failure to hand out
    // its URLs — those parts would bill forever. The abort is best-effort and
    // wrapped so a failing abort cannot mask the original error.
    try {
      await abortMultipartUpload(storagePath, uploadId);
    } catch {
      /* best-effort; the bucket lifecycle rule is the backstop */
    }
    throw err;
  }

  await incrementUploadCount(userId!);

  return NextResponse.json({ videoId, uploadId, partSize, parts });
}

export const POST = withJsonErrorBoundary("videos/multipart/create POST", postHandler);
