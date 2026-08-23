/**
 * GET /api/public/review/[token]
 *
 * The UNAUTHENTICATED read for the anonymous review page. Authorized solely by
 * the 32-hex capability token in the path — no session, no cookie, no account.
 *
 * Mounted under `/api/public/` deliberately: every auth gate in `middleware.ts`
 * is scoped to a path prefix (`/api/brand`, `/api/admin`, the creator API
 * allowlist, the editor/VA confinement blocks), and none of them match this
 * one. Putting it under a gated prefix would 401 the very callers it exists
 * for; putting the PAGE under `/posts/*` would have redirected anonymous
 * visitors to /login.
 *
 * WHAT IT RETURNS is defined exactly once, in `lib/review-link/public-view.ts`,
 * and pinned by an exact-object-equality test. See that file's header for the
 * per-field justification and the list of joined columns deliberately excluded.
 *
 * NOT AN EXISTENCE ORACLE: the only accepted input is the token. There is no
 * parameter anywhere on this surface that takes a post id, so the endpoint
 * cannot be asked whether a given post exists. A malformed token and an
 * unknown one return the identical 404.
 *
 * NEVER LOGS THE TOKEN: a logged token is a leaked token — logs reach Vercel,
 * error trackers, and support tickets. Diagnostics use the resolved post id
 * (already non-secret and useless without the token) and nothing else.
 */
import { NextRequest, NextResponse } from "next/server";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { toPublicReviewView } from "@/lib/review-link/public-view";
import { loadReferenceStats } from "@/lib/review-link/reference";
import {
  REVIEW_LINK_STATE,
  REVIEW_READ_RATE_LIMIT,
} from "@/lib/review-link/constants";
import { attachVisitorCookie } from "@/lib/review-link/visitor";
import type { PublicReviewResponse } from "@/lib/review-link/types";

/**
 * `no-store` on every response, success or failure. This payload is
 * per-token and mutates the moment someone acts, so a CDN or browser cache
 * would show a stale "still pending" page after an approval — and a cached
 * 404 would keep a freshly-minted link dead. Mirrors the portfolio live
 * endpoint's uncached-404 reasoning, applied to the whole surface.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Generic, bodyless-as-possible 404. Identical for malformed and unknown. */
function notFound(): NextResponse {
  return NextResponse.json(
    { error: "Not found" },
    { status: 404, headers: NO_STORE },
  );
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  // Rate-limit the READ too. It is cheap per call, but an unbounded public GET
  // keyed on a guessable-shaped path is how you let someone sweep for live
  // tokens; 60/min per IP makes that pointless without inconveniencing a real
  // reviewer whose page refetches after acting.
  const rl = await checkRateLimit(`review:get:${getClientIp(req)}`, REVIEW_READ_RATE_LIMIT);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const resolved = await resolveReviewLink(token);

  if (resolved.kind === "NOT_FOUND") return notFound();

  if (resolved.kind === "UNAVAILABLE") {
    // 200 with an explicit `state` rather than a status-code-only signal: the
    // page renders a DIFFERENT screen for expired / revoked / not-enabled, and
    // making the client branch on both a status code and a body is how those
    // three collapse into one wrong message. The body carries ONLY the reason —
    // no post data at all, so a dead link leaks nothing about the video.
    const body: PublicReviewResponse = { state: resolved.state };
    return NextResponse.json(body, { headers: NO_STORE });
  }

  // The reference video's live metrics. A SECOND query because the pointer has
  // no FK (see lib/review-link/reference.ts); it fails soft to null, and it is
  // skipped entirely for the ~99% of posts with no reference attached.
  const referenceStats = await loadReferenceStats(
    resolved.row.referenceVideoType,
    resolved.row.referenceVideoId,
  );

  const body: PublicReviewResponse = {
    state: REVIEW_LINK_STATE.OK,
    review: toPublicReviewView(resolved.row, new Date(), referenceStats),
  };

  // Soft-bind cookie (see lib/review-link/visitor.ts): a random per-visitor id
  // used ONLY for idempotency and "you already responded" rendering. Never an
  // authz control — a visitor with cookies blocked can still act.
  return attachVisitorCookie(
    req,
    NextResponse.json(body, { headers: NO_STORE }),
  );
}
