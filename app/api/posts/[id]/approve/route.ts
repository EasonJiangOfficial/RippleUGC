/**
 * POST /api/posts/[id]/approve
 *
 * The BRAND (owner or team member) approves a held post. On success the post
 * is released to publish: PENDING_APPROVAL → SCHEDULED, a publish-post job is
 * enqueued (5-min buffer if the scheduled time already passed), and the creator
 * is notified.
 *
 * Authorization (IDOR-safe): the caller MUST be the brand (owner / team member)
 * that owns the post's campaign. We resolve the caller's brandId server-side
 * via requireBrandSession and compare it to `post.campaign.brandId` — never
 * trust a client-supplied brand/campaign id. The post's campaign must also be
 * brand-sponsored (it is by construction once brandId matches a non-community
 * brand, but we still verify the post is genuinely PENDING_APPROVAL). *
 * RESPONSE (B8, the boosted outcome the UI branches on):
 *   200 { ok: true } plus, for a Boosted post, { held: false, swello, scheduleWarning? }
 *       swello: "AT_SWELLO" (already scheduled there; nothing new was sent)
 *               | the submit status for a post that was not at Swello yet
 *               (RECEIPT_PENDING / PENDING_CONFIRMATION / REFUSED / BLOCKED /
 *               DISABLED / ERROR). scheduleWarning is a sentence when the
 *               outcome is not a plain success.
 *   409 { error, code: "BOOSTED_APPROVAL_TOO_LATE" } after the approval
 *       deadline (the post is taken off Swello's schedule; pick a new time).
 *   400 { error, code: "BOOSTED_MIN_LEAD_TIME", earliestAt } for a boosted
 *       post not yet at Swello and under 3 hours from its slot.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { handleApprovalDecision } from "@/lib/messaging";
import { checkRateLimit } from "@/lib/rate-limit";
import { createNotification } from "@/lib/notification-service";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;

  const rl = await checkRateLimit(`approve:${userId}`, {
    maxRequests: 20,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      status: true,
      campaign: { select: { name: true, brandId: true } },
    },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // IDOR guard: the post's campaign must belong to THIS brand. A 404 (not 403)
  // avoids leaking which post ids exist under other brands.
  if (!post.campaign?.brandId || post.campaign.brandId !== brandId) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json(
      { error: `Post is ${post.status}, not pending approval` },
      { status: 409 },
    );
  }

  const actor = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true },
  });

  // Atomic compare-and-set inside handleApprovalDecision: only the winner of a
  // concurrent approve/reject proceeds to enqueue + notify. Losers get a 409.
  //
  // platform = null ⇒ ON-SITE decision: handleApprovalDecision stamps EVERY
  // pending ApprovalRecord for this post regardless of platform (Discord AND
  // Slack), so an in-app approve never strands a SLACK record at PENDING.
  // Hardcoding "DISCORD" here was the bug — a Slack-only campaign's record
  // would never be marked decided.
  const result = await handleApprovalDecision(
    id,
    null,
    "APPROVED",
    userId,
    actor?.name ?? "Brand",
  );

  if (!result.success) {
    const isConflict =
      (typeof result.error === "string" &&
        result.error.startsWith("Post is already")) ||
      result.code === "BOOSTED_APPROVAL_TOO_LATE";
    return NextResponse.json(
      {
        error: result.error,
        // B8: BOOSTED_APPROVAL_TOO_LATE / BOOSTED_MIN_LEAD_TIME (+ earliestAt).
        ...(result.code ? { code: result.code } : {}),
        ...(result.earliestAt ? { earliestAt: result.earliestAt } : {}),
      },
      { status: isConflict ? 409 : 400 },
    );
  }

  // Only the atomic-claim winner reaches here, so this fires at most once.
  // AWAITED, not fire-and-forget: a serverless function can be frozen the moment
  // the response is returned, and under load the unawaited insert landed after
  // the caller had already read the inbox. Still best-effort: a failed
  // notification must never turn a decision that WAS applied into an error.
  await createNotification({
    userId: post.userId,
    type: "BRAND_APPROVED",
    title: "Your post was approved",
    body: `Your post in "${post.campaign?.name ?? "a campaign"}" has been approved and will be published as scheduled.`,
    linkUrl: `/posts/${id}`,
  }).catch(() => {});

  return NextResponse.json({
    ok: true,
    ...(result.swello ? { held: false, swello: result.swello } : {}),
    ...(result.scheduleWarning ? { scheduleWarning: result.scheduleWarning } : {}),
  });
}

export const POST = routeHandler("posts/[id]/approve POST", postHandler);
