/**
 * GET /api/posts/[id]/retry-link?token=...
 *
 * PUBLIC, token-gated, one-click "Retry" from the post-failure email. A
 * logged-OUT creator clicks the link in their email and this re-publishes the
 * single FAILED target — no login, no visiting the site.
 *
 * Security: the only credential is the HMAC-signed token (lib/posts/retry-token.ts),
 * which is unforgeable, scoped to exactly one targetId, and time-limited. The
 * endpoint NEVER trusts the raw [id] in the URL — it always re-derives postId +
 * targetId from the verified token and requires the URL id to match. The actual
 * publish runs through the SAME guarded `retryPublishTarget` the session route
 * uses (FAILED-only, no-duplicate, cap-aware), so a GET-from-email is safe: it
 * is idempotent (replaying a link after success 409s on the FAILED guard).
 *
 * Outcome is conveyed by a 303 redirect to the public /retry-result page with a
 * friendly `status` query param.
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyRetryToken } from "@/lib/posts/retry-token";
import { prisma } from "@/lib/prisma";
import { enqueueRetryTarget } from "@/lib/queue";
import { isPostingPaused } from "@/lib/posting/maintenance";
import { isShutDown } from "@/lib/shutdown";
import {
  type RetryResultStatus,
  retryResultUrl,
} from "@/lib/posts/retry-result-status";

export const runtime = "nodejs";

/** 303 redirect to the public result page conveying `status`. */
function resultRedirect(req: NextRequest, status: RetryResultStatus): NextResponse {
  const base = process.env.NEXTAUTH_URL ?? new URL(req.url).origin;
  // 303 See Other → the follow-up is always a GET of the result page, even
  // though this handler was reached by a GET (belt-and-braces correctness).
  return NextResponse.redirect(retryResultUrl(base, status), 303);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: postIdFromUrl } = await params;
  const token = new URL(req.url).searchParams.get("token");

  const verified = verifyRetryToken(token);
  if (!verified) {
    return resultRedirect(req, "invalid");
  }

  // The token is the source of truth. Require the URL [id] to match the
  // signed postId so a tampered URL can never point a valid token at a
  // different post.
  if (verified.postId !== postIdFromUrl) {
    return resultRedirect(req, "invalid");
  }

  // Shutdown mode (lib/shutdown.ts): the emailed link acts on an account, so
  // it stops working, before any read of the post.
  if (await isShutDown()) return resultRedirect(req, "failed");

  // Light status check for a friendly result page (the worker re-validates
  // everything authoritatively). Replaying the link after a prior success — or
  // any non-FAILED state — lands on "already". The publish itself is ENQUEUED
  // to the worker (no inline 300s exposure), and the FAILED→PUBLISHING claim in
  // retryPublishTarget makes a re-click / re-enqueue unable to double-post.
  const target = await prisma.postTarget.findFirst({
    where: { id: verified.targetId, scheduledPostId: verified.postId },
    select: { status: true },
  });
  if (!target) return resultRedirect(req, "failed");
  if (target.status === "PUBLISHING") {
    // A prior retry / the worker is already finishing this one — it's in
    // flight, not "already published". Don't enqueue a duplicate.
    return resultRedirect(req, "processing");
  }
  if (target.status !== "FAILED") {
    // PUBLISHED / CANCELLED / etc. — nothing to retry (replaying the link after
    // a prior success lands here).
    return resultRedirect(req, "already");
  }

  // POSTING MAINTENANCE MODE: refuse before enqueueing, so the emailed retry
  // link does not report "processing" for a job the worker will drop. The
  // target stays FAILED and the same link works again once posting is back on.
  if (isPostingPaused()) return resultRedirect(req, "failed");

  try {
    await enqueueRetryTarget(verified.postId, verified.targetId);
    // "processing" → the public result page tells the creator we're republishing
    // and they can close the tab; the post updates itself when the worker lands.
    return resultRedirect(req, "processing");
  } catch (err) {
    console.error(
      "[retry-link] enqueueRetryTarget threw:",
      err instanceof Error ? err.message : String(err),
    );
    return resultRedirect(req, "failed");
  }
}
