/**
 * POST /api/public/review/[token]/approve
 *
 * The anonymous APPROVE. No session, no account — the token is the only key.
 *
 * OPTIONALLY carries `{ feedback }` (2026-07-30). A reviewer who is happy with
 * the video but has a suggestion for next time can now say so WITHOUT denying
 * work they approve of — the coupling the owner asked us to break. The note is
 * stored on `ScheduledPost.reviewFeedback` and has NO effect on the decision:
 * with or without it, this is the same approval, the same publish enqueue, and
 * the same 30-minute hold. `rejectionReason` stays null on this path.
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
import { z } from "zod";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import { MAX_REJECT_REASON_LENGTH } from "@/lib/messaging/decision";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { applyReviewLinkDecision } from "@/lib/review-link/actions";
import { REVIEW_WRITE_RATE_LIMIT } from "@/lib/review-link/constants";
import { attachVisitorCookie } from "@/lib/review-link/visitor";
import type { PublicReviewActionResponse } from "@/lib/review-link/types";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Everything optional — an approval with no body at all is the normal case and
 * is byte-identical to this route's pre-2026-07-30 behaviour. The schema exists
 * to BOUND anything that IS sent, not to demand it: the same
 * `MAX_REJECT_REASON_LENGTH` every other surface that persists reviewer text
 * clamps to, so an anonymous caller cannot bloat the row past what an
 * authenticated one can. A present-but-invalid body still 400s.
 */
const bodySchema = z.object({
  feedback: z.string().trim().max(MAX_REJECT_REASON_LENGTH).optional(),
});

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

  // `?? {}` on a failed parse covers "no body sent at all"; a present-but-
  // invalid body still 400s through the schema. Same shape as /deny.
  let parsed: z.infer<typeof bodySchema>;
  try {
    const raw = await req.json().catch(() => ({}));
    parsed = bodySchema.parse(raw ?? {});
  } catch {
    return NextResponse.json(
      { error: "Invalid request." },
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
    // The OPTIONAL note. Empty/whitespace normalizes to null downstream, so a
    // blank textarea is indistinguishable from no field at all. This does NOT
    // become a `rejectionReason` — see `applyReviewLinkDecision`.
    parsed.feedback?.trim() ? parsed.feedback.trim() : null,
    // Token folded in so revocation/expiry/rotation are re-enforced by the DB
    // in the authoritative write, not just by the resolve above.
    token,
  );

  if (!result.ok) {
    return NextResponse.json(
      // `code` (B8): a boosted refusal the page can name, e.g.
      // BOOSTED_APPROVAL_TOO_LATE after the approval deadline.
      { error: result.error, ...(result.code ? { code: result.code } : {}) },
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

export const POST = routeHandler(
  "public/review/[token]/approve POST",
  approveHandler,
);
