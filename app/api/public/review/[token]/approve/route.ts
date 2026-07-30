/**
 * POST /api/public/review/[token]/approve
 *
 * The anonymous APPROVE. No session, no account — the token is the only key.
 *
 * This is a REAL approval, by explicit owner decision made with the publish
 * consequence in front of them: it reuses `handleApprovalDecision` exactly as
 * the authenticated brand route does, so the post transitions
 * PENDING_APPROVAL -> SCHEDULED and a publish job is enqueued.
 *
 * The one difference from an authenticated approve is the pre-publish hold:
 * link approvals get 30 minutes (LINK_APPROVAL_PUBLISH_BUFFER_MS) instead of
 * the authenticated 5, plus a cancel path, because the actor is anonymous and
 * publication is irreversible.
 *
 * IDEMPOTENT: a double-click, a double-submit, and a browser retry all resolve
 * to the same single approval — see `applyReviewLinkDecision`.
 * RATE-LIMITED: 10 writes/min/IP, reusing `lib/rate-limit`.
 * NO IDOR: the post is resolved from the TOKEN; no post id is accepted.
 * NEVER LOGS THE TOKEN.
 */
import { NextRequest, NextResponse } from "next/server";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { applyReviewLinkDecision } from "@/lib/review-link/actions";
import { REVIEW_WRITE_RATE_LIMIT } from "@/lib/review-link/constants";
import { attachVisitorCookie } from "@/lib/review-link/visitor";
import type { PublicReviewActionResponse } from "@/lib/review-link/types";

const NO_STORE = { "Cache-Control": "no-store" } as const;

async function approveHandler(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  // Rate limit FIRST, before the token is even shape-checked. An
  // unauthenticated write endpoint that transitions a post to SCHEDULED and
  // publishes to a live social account is an abuse vector; bounding it is not
  // optional. Keyed on `getClientIp`, which trusts only `x-real-ip` — falling
  // back to the forgeable `x-forwarded-for` would let an attacker rotate the
  // header and defeat the limit entirely.
  const rl = await checkRateLimit(
    `review:approve:${getClientIp(req)}`,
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

  const resolved = await resolveReviewLink(token);
  if (resolved.kind === "NOT_FOUND") {
    return NextResponse.json(
      { error: "Not found" },
      { status: 404, headers: NO_STORE },
    );
  }
  // A revoked, expired, or switched-off link cannot ACT, not merely cannot be
  // read. This is the same resolver the GET uses, which is the point: the
  // revocation and expiry checks cannot exist on the read path but go missing
  // on the write path.
  if (resolved.kind === "UNAVAILABLE") {
    return NextResponse.json(
      { state: resolved.state },
      { status: 403, headers: NO_STORE },
    );
  }

  const result = await applyReviewLinkDecision(
    resolved.row.id,
    resolved.row.campaign?.brandId ?? null,
    "APPROVED",
    null, // an approve carries no reason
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
  "public/review/[token]/approve POST",
  approveHandler,
);
