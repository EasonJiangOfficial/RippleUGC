/**
 * POST /api/public/review/[token]/deny
 *
 * The anonymous DENY — the owner's second verb ("approve the video or deny
 * it"). No session, no account; the token is the only key.
 *
 * WHY THIS IS A SEPARATE ROUTE FROM `/feedback` RATHER THAN AN OPTIONAL FIELD.
 * The two produce the same outcome (`handleApprovalDecision(REJECTED)`), but
 * `/feedback` REQUIRES a non-empty reason by schema, and that requirement is
 * worth keeping: it is what stops a reviewer submitting an empty "changes
 * requested" that tells the creator nothing. Relaxing that field to optional
 * would have made every reasoned denial silently droppable. So deny gets its
 * own endpoint whose contract is "no reason, and that is the point", and the
 * two remain independently rate-limited and independently testable.
 *
 * SINCE 2026-07-30 THE PAGE DOES SEND A NOTE HERE, and `/feedback` is no longer
 * on the page's path at all. Feedback became a modifier on either decision
 * rather than a synonym for denying (owner: "an additional thing that could be
 * added on top of the deny or accept status"), so the page posts one optional
 * `feedback` field to whichever of `/approve` or `/deny` the reviewer chose.
 * `/feedback` is KEPT and unchanged — it is a published endpoint with its own
 * tests, and its reason-is-REQUIRED contract remains the right one for any
 * caller whose intent is specifically "reject and say why".
 *
 * A note is bounded by the same `MAX_REJECT_REASON_LENGTH` every other surface
 * that writes `rejectionReason` uses, so an anonymous caller cannot bloat the
 * row past what an authenticated one can.
 *
 * IDEMPOTENT: a double-click, a double-submit, and a browser retry all resolve
 * to the same single denial — see `applyReviewLinkDecision`.
 * RATE-LIMITED: 10 writes/min/IP, the same bucket size as approve.
 * NO IDOR: the post is resolved from the TOKEN; no post id is accepted.
 * NEVER LOGS THE TOKEN.
 *
 * RECOVERABLE, unlike approve. A denied post is REJECTED, not published and not
 * cancelled: the brand or creator can re-queue it to PENDING_APPROVAL. That
 * asymmetry is deliberate — the destructive direction (publishing to a live
 * social account) is the one that gets the 30-minute hold and the loud
 * notification; saying "no" is always undoable.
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
 * Everything optional. A denial with no body at all is the normal case; the
 * schema exists to BOUND anything that is sent, not to demand it.
 *
 * TWO accepted field names, deliberately. `feedback` is the canonical one as of
 * 2026-07-30 — the review page now sends the SAME field to `/approve` and
 * `/deny`, because the note is a modifier on either decision rather than a
 * property of denying (owner: "an additional thing that could be added on top
 * of the deny or accept status"). `reason` is retained because it is this
 * route's existing published contract and is covered by existing tests;
 * dropping it would break any caller already using it for no benefit.
 * `feedback` wins if both are somehow sent.
 */
const bodySchema = z.object({
  feedback: z.string().trim().max(MAX_REJECT_REASON_LENGTH).optional(),
  reason: z.string().trim().max(MAX_REJECT_REASON_LENGTH).optional(),
});

async function denyHandler(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  // Rate limit FIRST, before the token is even shape-checked — same reasoning
  // as approve. Keyed on `getClientIp`, which trusts only `x-real-ip`; falling
  // back to the forgeable `x-forwarded-for` would let an attacker rotate the
  // header and defeat the limit entirely. Its own bucket, so exhausting deny
  // cannot lock a reviewer out of approving.
  const rl = await checkRateLimit(
    `review:deny:${getClientIp(req)}`,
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

  // A body is optional; a MALFORMED body is not silently ignored. `?? {}` on a
  // failed parse covers "no body sent at all" (the page's own request), while a
  // present-but-invalid body still 400s through the schema.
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
  // read — the same resolver the GET uses, so the checks cannot exist on one
  // path and go missing on the other.
  if (resolved.kind === "UNAVAILABLE") {
    return NextResponse.json(
      { state: resolved.state },
      { status: 403, headers: NO_STORE },
    );
  }

  // An empty string is normalized to null so `toPublicStatus` reports DENIED
  // rather than CHANGES_REQUESTED-with-blank-notes.
  const raw = parsed.feedback ?? parsed.reason;
  const reason = raw?.trim() ? raw.trim() : null;

  const result = await applyReviewLinkDecision(
    resolved.row.id,
    resolved.row.campaign?.brandId ?? null,
    "REJECTED",
    reason,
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
  "public/review/[token]/deny POST",
  denyHandler,
);
