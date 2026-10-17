/**
 * POST /api/posts/[id]/reject
 *
 * The BRAND (owner or team member) rejects a held post. On success the post
 * transitions PENDING_APPROVAL → REJECTED, the (optional) reason is recorded,
 * and the creator is notified. The post is NOT published.
 *
 * Authorization (IDOR-safe): identical to the approve route — the caller's
 * brandId (resolved server-side via requireBrandSession) MUST match the post's
 * campaign brandId. Never trust a client-supplied brand/campaign id.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { handleApprovalDecision } from "@/lib/messaging";
import { checkRateLimit } from "@/lib/rate-limit";
import { createNotification } from "@/lib/notification-service";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;

  const rl = await checkRateLimit(`reject:${userId}`, {
    maxRequests: 20,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;

  const body = await req.json().catch(() => ({}));
  const rawReason = typeof body?.reason === "string" ? body.reason.trim() : "";
  // Cap the stored reason so a crafted request can't bloat the row.
  const reason = rawReason ? rawReason.slice(0, 1000) : undefined;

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

  // IDOR guard — see approve route.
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

  // platform = null ⇒ ON-SITE decision: stamp EVERY pending ApprovalRecord for
  // this post (Discord AND Slack), so an in-app reject never strands a SLACK
  // record at PENDING. See the approve route for the rationale.
  //
  // The reason rides through the dispatcher (DecisionOptions) — the SAME
  // persistence + creator-email path the Discord/Slack reject modals use:
  // it is written inside the winner's atomic claim (a losing concurrent
  // rejecter can never overwrite it) and quoted in the decision email.
  const result = await handleApprovalDecision(
    id,
    null,
    "REJECTED",
    userId,
    actor?.name ?? "Brand",
    undefined,
    { reason: reason ?? null },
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

  const reasonText = reason ? ` Reason: "${reason}"` : "";
  // AWAITED, not fire-and-forget: a serverless function can be frozen the moment
  // the response is returned, and under load the unawaited insert landed after
  // the caller had already read the inbox. Still best-effort: a failed
  // notification must never turn a decision that WAS applied into an error.
  await createNotification({
    userId: post.userId,
    type: "BRAND_REJECTED",
    title: "Your post was rejected",
    body: `Your post in "${post.campaign?.name ?? "a campaign"}" was rejected.${reasonText}`,
    linkUrl: `/posts/${id}`,
  }).catch(() => {});

  // B8: a held Boosted post at Swello is taken off its schedule and refunded
  // (swello "CANCELLED"), or the cancellation is sent but not all proven yet
  // ("CANCEL_PENDING", with scheduleWarning).
  return NextResponse.json({
    ok: true,
    ...(result.swello ? { swello: result.swello } : {}),
    ...(result.scheduleWarning ? { scheduleWarning: result.scheduleWarning } : {}),
  });
}

export const POST = routeHandler("posts/[id]/reject POST", postHandler);
