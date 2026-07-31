/**
 * POST /api/public/review/[token]/feedback
 *
 * The anonymous REQUEST CHANGES. No session, no account — the token is the
 * only key.
 *
 * Like approve, this is REAL, not provisional: a reviewer whose comments never
 * reach the creator is useless. It reuses `handleApprovalDecision(REJECTED)`
 * with the reason, which writes `ScheduledPost.rejectionReason` — the single
 * source of truth the creator's UI and the campaign feedback feed already
 * read. Unlike an approval, this is RECOVERABLE: the brand/creator can re-queue
 * a rejected post back to PENDING_APPROVAL.
 *
 * The denial-of-service risk of an anonymous party being able to block a post
 * is mitigated by the layered controls — the 7-day expiry, the two-party gate,
 * the rate limit, revocation, and a loud brand notification — rather than by
 * neutering the action.
 *
 * IDEMPOTENT, RATE-LIMITED, NO IDOR, NEVER LOGS THE TOKEN — same as approve.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { MAX_REJECT_REASON_LENGTH } from "@/lib/messaging/decision";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { applyReviewLinkDecision } from "@/lib/review-link/actions";
import { REVIEW_WRITE_RATE_LIMIT } from "@/lib/review-link/constants";
import { attachVisitorCookie } from "@/lib/review-link/visitor";
import type { PublicReviewActionResponse } from "@/lib/review-link/types";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Feedback must be non-empty and bounded. The upper bound is the SAME
 * `MAX_REJECT_REASON_LENGTH` the Discord/Slack reject modal enforces, so every
 * surface that writes `rejectionReason` clamps identically and an anonymous
 * caller cannot bloat the row past what the authenticated paths allow.
 * `handleApprovalDecision` re-normalizes internally regardless — this is the
 * boundary check that produces a clean 400 instead of a silent truncation.
 */
const bodySchema = z.object({
  feedback: z.string().trim().min(1).max(MAX_REJECT_REASON_LENGTH),
});

async function feedbackHandler(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  const rl = await checkRateLimit(
    `review:feedback:${getClientIp(req)}`,
    REVIEW_WRITE_RATE_LIMIT,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: { ...NO_STORE, "Retry-After": String(rl.retryAfterSec) },
      },
    );
  }

  let parsed: z.infer<typeof bodySchema>;
  try {
    parsed = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json(
      { error: "Please enter your feedback." },
      { status: 400, headers: NO_STORE },
    );
  }

  const resolved = await resolveReviewLink(token);
  if (resolved.kind === "NOT_FOUND") {
    return NextResponse.json(
      { error: "Not found" },
      { status: 404, headers: NO_STORE },
    );
  }
  if (resolved.kind === "UNAVAILABLE") {
    return NextResponse.json(
      { state: resolved.state },
      { status: 403, headers: NO_STORE },
    );
  }

  const result = await applyReviewLinkDecision(
    resolved.row.id,
    resolved.row.campaign?.brandId ?? null,
    "REJECTED",
    parsed.feedback,
    // Token folded in so revocation/expiry/rotation are re-enforced by the DB
    // in the authoritative write, not just by the resolve above.
    token,
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: NO_STORE },
    );
  }

  const body: PublicReviewActionResponse = {
    ok: true,
    status: result.status,
    applied: result.applied,
  };
  return attachVisitorCookie(
    req,
    NextResponse.json(body, { headers: NO_STORE }),
  );
}

export const POST = withJsonErrorBoundary(
  "public/review/[token]/feedback POST",
  feedbackHandler,
);
