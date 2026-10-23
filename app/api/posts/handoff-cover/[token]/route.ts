/**
 * GET /api/posts/handoff-cover/[token] — the ONLY consumer of the `cover_url`
 * cell in the staff handoff Sheet (lib/sheets/handoff-writer.ts).
 *
 * The sheet holds a stable link to THIS route, never a raw S3 signed URL — see
 * lib/sheets/handoff-cover-link.ts for why, and lib/sheets/handoff-video-link.ts
 * for the original statement of the same rule. Verifying the token proves the
 * link was minted by us for this exact (post, video); it does not by itself
 * grant access. Every hit mints a FRESH 300-second signed URL and 302s.
 *
 * No session check, for the same reason the sibling video route has none: the
 * partner who posts from the sheet has no Ripple account, and the unforgeable
 * token IS the capability.
 *
 * ═══ THE THREE COVERS, AND WHERE EACH ONE'S PIXELS COME FROM ═══════════════
 *
 *   1. UPLOADED IMAGE (`coverImagePath`) — already the exact bytes we would
 *      publish (sharp cropped it at save time, see lib/posts/cover-crop-image.ts).
 *      Signed and served directly. No render, no wait.
 *
 *   2. PICKED FRAME (`coverFrameMs`, no crop) and
 *   3. PICKED FRAME + CROP (`coverCrop`) — a millisecond offset is not a cover
 *      a human can use, so it must become a JPEG. `renderCoverStill` treats (2)
 *      as (3) with `z = 1`, because the uncropped case IS the centred 9:16 fit.
 *
 * ═══ WHY THE RENDER IS LAZY, AND WHAT A COLD CLICK LOOKS LIKE ══════════════
 * ffmpeg has never run inside the Next app (@ffmpeg-installer's binary is not
 * traced into a Vercel function), and a BOOSTED post never reaches the publish
 * worker where the crop render already lives. So the render happens in the
 * housekeeping worker (worker/cover-still.ts) and this route only ASKS for it.
 *
 * Eagerly enqueuing at handoff-write time was rejected: the writer is
 * PRISMA/FETCH-ONLY by design and importing lib/queue there would open a Redis
 * connection in every unit test that touches it.
 *
 * So the first click on a frame cover enqueues and waits, briefly, for the
 * object to appear; every later click is one HEAD. If the render has not
 * landed inside the budget the answer is an honest 202 telling the partner to
 * try again in a minute — never a broken image and never a redirect to a key
 * that is not there yet.
 *
 * ⚠️ A post with NO cover is a 404 with a plain explanation, and the Sheet cell
 * is EMPTY in that case anyway (the writer never mints a link without a cover)
 * — blank means "the platform picks its own frame".
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyHandoffCoverToken } from "@/lib/sheets/handoff-cover-link";
import { createSignedDownloadUrl, objectExists } from "@/lib/storage";
import { coverCropTag, NO_CROP, parseCoverCrop } from "@/lib/posts/cover-crop";
import { renderedCoverStoragePath } from "@/lib/posts/cover-render";
import { enqueueCoverStill } from "@/lib/queue";

/** Short — this URL is fetched immediately by the browser following the 302. */
const SIGNED_URL_TTL_SEC = 300;

/**
 * How long a COLD click waits for the worker before answering "not yet".
 *
 * A seeked single-frame grab is a second or two even on a multi-GB source, so
 * this is generous. Kept well under a serverless function's ceiling on purpose:
 * an honest 202 beats a gateway timeout, which a partner reads as "the link is
 * broken".
 *
 * ponytail: a 1s HEAD poll rather than BullMQ QueueEvents. Swap it for
 * `job.waitUntilFinished` only if cold clicks ever get slower than this budget.
 */
const RENDER_WAIT_MS = 12_000;
const RENDER_POLL_MS = 1_000;

function notFound(message: string) {
  return NextResponse.json({ error: message }, { status: 404 });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const verified = verifyHandoffCoverToken(token);
  if (!verified) {
    return notFound("This cover link is invalid or has expired.");
  }

  // Same staleness guard the video route makes: the video must STILL be the
  // one attached to the post the token names, or a swapped video would keep
  // serving the old cover under a link that looks current.
  const post = await prisma.scheduledPost.findUnique({
    where: { id: verified.postId },
    select: { videoId: true },
  });
  if (!post || post.videoId !== verified.videoId) {
    return notFound("This post's cover is no longer available.");
  }

  const video = await prisma.video.findUnique({
    where: { id: verified.videoId },
    select: {
      id: true,
      userId: true,
      storagePath: true,
      coverImagePath: true,
      coverFrameMs: true,
      coverCrop: true,
    },
  });
  if (!video) {
    return notFound("This post's cover is no longer available.");
  }

  // (1) An uploaded image is already the bytes we would publish.
  if (video.coverImagePath) {
    const url = await createSignedDownloadUrl(
      video.coverImagePath,
      SIGNED_URL_TTL_SEC,
    );
    return NextResponse.redirect(url, { status: 302 });
  }

  // (2)/(3) A frame, with or without a crop.
  if (typeof video.coverFrameMs !== "number" || video.coverFrameMs < 0) {
    return notFound(
      "This post has no cover — the platform picks its own frame.",
    );
  }

  const crop = parseCoverCrop(video.coverCrop) ?? NO_CROP;
  const key = renderedCoverStoragePath(
    video.userId,
    video.id,
    video.coverFrameMs,
    crop,
  );

  if (!(await objectExists(key))) {
    await enqueueCoverStill(video.id, coverCropTag(video.coverFrameMs, crop));
    const deadline = Date.now() + RENDER_WAIT_MS;
    let rendered = false;
    while (!rendered && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, RENDER_POLL_MS));
      rendered = await objectExists(key);
    }
    if (!rendered) {
      return NextResponse.json(
        {
          status: "rendering",
          error:
            "This cover is still being prepared. Open the link again in a " +
            "minute — nothing is wrong with the post.",
        },
        { status: 202 },
      );
    }
  }

  const url = await createSignedDownloadUrl(key, SIGNED_URL_TTL_SEC);
  return NextResponse.redirect(url, { status: 302 });
}
