/**
 * POST /api/posts/[id]/self-approve
 *
 * The CREATOR releases their OWN self-held post: PENDING_APPROVAL → SCHEDULED,
 * a publish job is enqueued, targets are promoted. This is the counterpart of
 * `/approve` (which is brand-only and 404s on a campaign with no brand), and it
 * exists because the creator-side "Require approval before publishing" toggle
 * (lib/approval/gate.ts, creator branch) can hold a post that NO brand can
 * release — there is no brand queue, no Discord/Slack routing, no timeout, and
 * no auto-release anywhere in the system for such a row.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * AUTHORIZATION, and why this cannot become a way past a BRAND's gate.
 *
 *  1. `requireSession` (NOT `requireBrandSession`) + `post.userId === userId`.
 *     Anyone else gets the same 404 a missing post gets — no enumeration.
 *  2. `creatorRequireApproval === true` is required. A post held by a BRAND has
 *     that column null/false, so this route refuses it outright (404) and the
 *     brand's own /approve stays the only release.
 *  3. Belt AND braces: even for a row that DOES carry the creator flag, if the
 *     campaign currently has a live brand gate we refuse with 403. That check
 *     reads RAW COLUMNS (`brandId`, `requireApproval`, `approvalMode`) rather
 *     than `isBrandSponsoredCampaign`, deliberately: `isBrandSponsoredCampaign`
 *     needs `brand.orgType` loaded and returns false when it is missing, which
 *     is the right failure direction for a HOLD decision and the WRONG one for
 *     a RELEASE decision. Raw columns cannot be widened by a forgotten select.
 *
 * WHY THIS CAN NEVER STRAND A POST. The gate's creator branch only holds when
 * `campaign == null || campaign.brandId == null`. Rule 3 only refuses when
 * `campaign.brandId != null`. The two sets are disjoint, so every self-held
 * post is self-releasable. Rule 3 is reachable only if the campaign gained a
 * brand AFTER the hold — and in exactly that case the brand's /approve now
 * matches on brandId and the post appears in the brand approval queue, so it is
 * still not stuck. (The PATCH route's `releaseFromHold` covers the third case:
 * a held post moved to a non-approval campaign or detached entirely.)
 *
 * The decision itself is NOT reimplemented: `handleApprovalDecision` owns the
 * atomic PENDING_APPROVAL compare-and-set, the publish enqueue with
 * rollback-on-failure, the PostTarget cascade, the ApprovalRecord stamping, the
 * creator email, and the Ultra dispatch branch. It contains no brand check of
 * its own and never consults `lib/posts/status-transitions.ts`, so
 * `USER_TRANSITIONS` stays untouched — a creator still cannot PATCH
 * PENDING_APPROVAL → SCHEDULED. *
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
import { requireSession } from "@/lib/session";
import { handleApprovalDecision } from "@/lib/messaging";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`self-approve:${userId}`, {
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
      creatorRequireApproval: true,
      campaign: {
        select: {
          name: true,
          brandId: true,
          requireApproval: true,
          approvalMode: true,
        },
      },
    },
  });

  // IDOR guard: another user's post is indistinguishable from a missing one.
  if (!post || post.userId !== userId) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Only a genuinely SELF-held row. A brand-held post (flag null/false) gets the
  // same 404 — this route must never be a second door onto the brand's queue.
  if (post.creatorRequireApproval !== true) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  if (post.status !== "PENDING_APPROVAL") {
    return NextResponse.json(
      { error: `Post is ${post.status}, not pending approval` },
      { status: 409 },
    );
  }

  // Rule 3 above — an ACTIVE brand gate wins, on raw columns.
  const campaign = post.campaign;
  if (
    campaign?.brandId != null &&
    campaign.requireApproval === true &&
    campaign.approvalMode !== "NONE"
  ) {
    return NextResponse.json(
      {
        error:
          "This post is awaiting brand approval: only the brand can release it.",
      },
      { status: 403 },
    );
  }

  const actor = await prisma.user.findUnique({
    where: { id: userId! },
    select: { name: true },
  });

  // Atomic compare-and-set inside handleApprovalDecision: only the winner of a
  // concurrent release proceeds to enqueue. Losers get a 409.
  //
  // platform = null ⇒ ON-SITE decision: every pending ApprovalRecord for this
  // post is stamped regardless of platform (a self-held post normally has none,
  // but a post that was brand-held earlier in its life can).
  const result = await handleApprovalDecision(
    id,
    null,
    "APPROVED",
    userId!,
    actor?.name ?? "Creator",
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

  // No notification here on purpose: the creator IS the actor. The brand
  // /approve route notifies because the decider and the owner are different
  // people; here that would be telling someone what they just did.
  return NextResponse.json({
    ok: true,
    ...(result.swello ? { held: false, swello: result.swello } : {}),
    ...(result.scheduleWarning ? { scheduleWarning: result.scheduleWarning } : {}),
  });
}

export const POST = routeHandler(
  "posts/[id]/self-approve POST",
  postHandler,
);
