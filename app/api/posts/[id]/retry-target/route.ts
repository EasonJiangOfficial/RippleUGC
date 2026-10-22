/**
 * POST /api/posts/[id]/retry-target
 * Retry publishing a single failed PostTarget.
 *
 * This route owns SESSION AUTH + OWNERSHIP + RATE LIMITING, then ENQUEUES the
 * retry to the BullMQ publish worker and returns 202 immediately. The actual
 * guarded publish flow (FAILED guard, atomic claim, PFM still-processing
 * adoption, publish, status recompute, cap handling) lives in the shared
 * `retryPublishTarget` (lib/posts/retry-publish.ts) and now runs in the worker
 * — NOT inline in this request. Running it inline meant the slow PFM publish +
 * up-to-5-min poll could blow past Vercel's 300s function limit, 504 the
 * request, and strand the target in PUBLISHING ("post stuck posting"). The
 * worker has no serverless time cap; the UI reflects PUBLISHING→PUBLISHED/FAILED
 * via refetch / the post's SSE event stream (retryPublishTarget emits
 * publishPostEvent). The atomic FAILED→PUBLISHING claim makes a double-enqueue
 * / double-click unable to double-post.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { enqueueRetryTarget } from "@/lib/queue";
import {
  isPostingPaused,
  POSTING_PAUSED_STATUS,
  postingPausedResponseBody,
} from "@/lib/posting/maintenance";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { routeHandler } from "@/lib/api/json-boundary";
import { POST_TRANSPORT_OWNED_CODE } from "@/lib/swello/post-mutation-policy";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";

// Spelled here, not imported: lib/posts/retry-publish.ts drags the publishers,
// storage and redis into the request. The worker path refuses with the same
// sentence (TRANSPORT_OWNED_RETRY_COPY there); a test pins the two together.
const TRANSPORT_OWNED_RETRY_COPY = "Boosted posting has ended, so this post can't be retried from here.";
const CANCELLED_RETRY_COPY = "This post was cancelled, so it can't be retried.";

const schema = z.object({
  targetId: z.string().min(1),
});

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`retry-target:${userId}`, { maxRequests: 10, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many retries. Wait a moment." }, { status: 429 });

  const { id: postId } = await params;
  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "targetId is required" }, { status: 400 });
  }

  const { targetId } = parsed.data;

  // Ownership check — confirm this post belongs to the session user before
  // touching the target. A non-owner gets 404 (not 403) so we don't leak the
  // existence of someone else's post.
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId: userId! },
    select: { id: true, status: true, publishTransport: true, premiumRail: true },
  });
  if (!post) return NextResponse.json({ error: "Post not found" }, { status: 404 });

  // B13: a post owned by the posting partner (SWELLO / SWELLO_PENDING) is never
  // published by this worker path. The worker refuses it as "another
  // transport", so enqueueing only toasted "Posting…" and did nothing. Say so
  // here, before anything is queued. A plain `!= null` (not the fail-closed
  // helper) so a mock row without the column still reads as a legacy post.
  if (post.publishTransport != null || post.premiumRail === true) {
    return NextResponse.json({ error: TRANSPORT_OWNED_RETRY_COPY, code: POST_TRANSPORT_OWNED_CODE }, { status: 409 });
  }
  // Review F5: the engine refuses these too; saying so here keeps the UI from
  // toasting "Posting…" for a retry that can never run.
  if (post.status === "CANCELLED") {
    return NextResponse.json({ error: CANCELLED_RETRY_COPY }, { status: 409 });
  }

  // Light pre-validation for immediate feedback — the worker re-checks every
  // guard authoritatively (atomic claim, campaign-intact, cap, video present).
  const target = await prisma.postTarget.findFirst({
    where: { id: targetId, scheduledPostId: postId },
    select: { status: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true },
  });
  if (!target) {
    return NextResponse.json({ error: "Target not found" }, { status: 404 });
  }
  if (target.status !== "FAILED") {
    // Mirrors retryPublishTarget's guard — only FAILED targets are retryable.
    // A PUBLISHING target is already (re)posting; accepting it could double-post.
    return NextResponse.json(
      {
        error: `Target is ${target.status}. Only failed targets can be retried.`,
      },
      { status: 409 },
    );
  }
  if (hasExplicitSwelloIntent(target)) {
    return NextResponse.json({ error: TRANSPORT_OWNED_RETRY_COPY, code: POST_TRANSPORT_OWNED_CODE }, { status: 409 });
  }

  // POSTING MAINTENANCE MODE: refuse before enqueueing. Without this the
  // route returns 202 and the worker silently drops the job — the exact
  // silent no-op this incident is about. The target is left FAILED, untouched
  // and retryable, so the creator can simply click Retry again afterwards.
  if (isPostingPaused()) {
    return NextResponse.json(postingPausedResponseBody(), {
      status: POSTING_PAUSED_STATUS,
    });
  }

  // Enqueue to the worker and return immediately — no inline publish, no 300s
  // exposure. The worker's atomic FAILED→PUBLISHING claim guards double-posts.
  await enqueueRetryTarget(postId, targetId);
  return NextResponse.json({ ok: true, status: "queued" }, { status: 202 });
}

export const POST = routeHandler("posts/[id]/retry-target POST", postHandler);
