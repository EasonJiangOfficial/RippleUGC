/**
 * POST /api/posts/[id]/review-link/cancel
 *
 * The CREATOR's undo for an approval that arrived through the anonymous public
 * review link — the same action the brand already has at
 * `/api/brand/posts/[id]/review-link/cancel`, scoped to the post's OWNER
 * instead of to a brand.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (and why it shipped in the same change as the creator-side
 * "Require approval" toggle, not later).
 *
 * The 30-minute publish floor (`LINK_APPROVAL_PUBLISH_BUFFER_MS`) is what makes
 * a mistaken or malicious link decision survivable, and it is only worth having
 * if there is something the notified party can DO during it. Until now the only
 * cancel endpoint required a brand session and 404'd whenever
 * `campaign.brandId` was null.
 *
 * The creator toggle puts posts on OWN campaigns into PENDING_APPROVAL for the
 * first time. Those posts' already-minted review links become genuinely
 * actionable — an anonymous holder can now publish to the creator's own
 * connected social accounts. The creator gets a notification the moment that
 * happens (`lib/review-link/actions.ts`), and that notification has to point at
 * an undo the creator can actually perform. This is it. Without it the alert
 * would say "open the post to cancel" and the cancel would 404.
 *
 * Scoped to LINK-sourced approvals only — `cancelLinkApproval` refuses unless
 * `reviewDecidedVia === PUBLIC_LINK` — so this never becomes a second, less
 * guarded way to unwind a normal authenticated brand decision on a post the
 * creator happens to own.
 *
 * Idempotent and safe-if-already-published; the outcomes are distinct so the UI
 * can say "cancelled", "already back in review", or "too late, it published".
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { cancelLinkApproval } from "@/lib/review-link/cancel";

type Params = { params: Promise<{ id: string }> };

async function cancelHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`review-link:cancel:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;

  // IDOR guard — OWNERSHIP, not brand membership. Same 404 shape as the brand
  // route: another user's post is indistinguishable from a missing one.
  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { id: true, userId: true },
  });
  if (!post || post.userId !== userId) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const result = await cancelLinkApproval(post.id);

  // Every outcome is a 200 with an explicit discriminator: none of these is a
  // client error, and the UI needs to distinguish them to say something true.
  return NextResponse.json({ ok: result.ok, outcome: result.outcome });
}

export const POST = withJsonErrorBoundary(
  "posts/[id]/review-link/cancel POST",
  cancelHandler,
);
